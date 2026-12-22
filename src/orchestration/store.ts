import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core/workflow";
import { FileMemoryStore } from "@future-agi/omega-memory";
import type { Evidence, Handoffs, Stage } from "./contracts.js";
import type { ProposalState } from "./refactoring.js";
import type { SonarBinding, SonarEvidence } from "../sonar.js";
import { WorkflowRequestError } from "./workflow-error.js";

export const jobStatuses = ["queued", "running", "succeeded", "incomplete", "failed"] as const;
export const failureCodes = ["APPROVAL_CHANGED", "SCAN_FAILED", "INVALID_HANDOFF", "NO_TOOL_RECEIPT", "MODEL_BUDGET", "PROVIDER_QUOTA",
  "PROVIDER_AUTH", "PROVIDER_UPSTREAM", "PROVIDER_NETWORK", "PROVIDER_REJECTED", "DEADLINE", "RESTART_LIMIT", "WORKFLOW_FAILED"] as const;
export type Failure = typeof failureCodes[number];
export type JobStatus = typeof jobStatuses[number];
export type Job = {
  id: string; repository: string; commit: string; sourceId: string; policyId: string; model: string;
  requestBudget: number; timeoutMs: number; status: JobStatus; createdAt: string; updatedAt: string;
  startedAt?: string; endedAt?: string; failure?: Failure; executions: number; workflowRunId?: string; workflowTraceId?: string;
  checkpoint?: AgentWorkflowCheckpoint; memory: Partial<Record<Stage, string>>; activity: Activity[]; requests: ModelAttempt[]; taskIds: string[];
  refactoringApproved?: true; proposal?: ProposalState; sonarBinding?: SonarBinding; sonarEvidence?: SonarEvidence; scheduled?: true;
};
export type Activity = { at: string; event: string; node?: string; attempt?: number; code?: Failure; runId?: string; traceId?: string; toolId?: string };
export type ModelAttempt = { number: number; node: string; at: string; endedAt?: string; httpStatus?: number; code?: Failure };

const now = () => new Date().toISOString();
const parse = <T>(value: string): T => JSON.parse(value) as T;
const terminal = (status: JobStatus) => status !== "queued" && status !== "running";
function killed(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}
function canonical(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw error;
    return join(canonical(dirname(path)), relative(dirname(path), path));
  }
}
function within(parent: string, child: string) {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
export function verifyRoot(root: string, protectedRoots: string[]) {
  root = canonical(resolve(root));
  if (!protectedRoots.length) return;
  for (const path of protectedRoots) {
    const target = canonical(resolve(path));
    // A shared parent could also make controlled sidecar names collide with a target.
    if (within(target, root) || within(root, target)) throw new Error("Workflow state must be separate from approved target repositories.");
  }
}

export class RunStore {
  private readonly db: DatabaseSync;
  private readonly root: string;
  constructor(root: string, protectedRoots: string[], readOnly = false) {
    this.root = canonical(resolve(root));
    verifyRoot(this.root, protectedRoots);
    if (!readOnly) mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(this.root, "workflow.sqlite"), { readOnly });
    try {
      if (readOnly) {
        // SQLite can open a corrupt file or an unrelated database without loading its schema.
        this.db.prepare("SELECT id, state, evidence FROM jobs ORDER BY created LIMIT 0");
      } else {
        this.db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
          CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, status TEXT NOT NULL, owner INTEGER, created TEXT NOT NULL, state TEXT NOT NULL, evidence TEXT
          );`);
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private read<T>(query: () => T): T {
    try { return query(); }
    catch { throw new WorkflowRequestError(503, "WORKFLOW_STORAGE_UNAVAILABLE"); }
  }

  recent(bindings: string) {
    return this.read(() => {
      const rows = this.db.prepare(`SELECT state FROM jobs WHERE EXISTS (
        SELECT 1 FROM json_each(?) AS approved
        WHERE approved.key = json_extract(state, '$.repository') AND approved.value = json_extract(state, '$.sourceId')
      ) ORDER BY created DESC, id DESC LIMIT 50`).all(bindings) as { state: string }[];
      return rows.map(row => parse<Job>(row.state));
    });
  }

  latestSonarEvidence(alias: string, sourceId: string, { project, branch, scope }: SonarBinding) {
    return this.read(() => {
      const row = this.db.prepare(`WITH binding(alias, source_id, project, branch, scope) AS (VALUES (?, ?, ?, ?, ?))
        SELECT json_extract(state, '$.sonarEvidence') AS evidence FROM jobs, binding
        WHERE json_extract(state, '$.repository') = alias AND json_extract(state, '$.sourceId') = source_id
          AND json_extract(state, '$.sonarBinding.project') = project AND json_extract(state, '$.sonarBinding.branch') = branch
          AND json_extract(state, '$.sonarBinding.scope') = scope
          AND json_extract(state, '$.sonarEvidence.binding.project') = project AND json_extract(state, '$.sonarEvidence.binding.branch') = branch
          AND json_extract(state, '$.sonarEvidence.binding.scope') = scope
          AND json_extract(state, '$.sonarEvidence.requestedRevision') = json_extract(state, '$.commit')
          AND (json_extract(state, '$.sonarEvidence.status') = 'unavailable' OR (
            json_extract(state, '$.sonarEvidence.status') = 'matched'
            AND json_extract(state, '$.sonarEvidence.analyzedRevision') = json_extract(state, '$.commit')
          )) AND json_type(state, '$.sonarEvidence.observedAt') = 'text'
        ORDER BY json_extract(state, '$.sonarEvidence.observedAt') DESC, created DESC, id DESC LIMIT 1`)
        .get(alias, sourceId, project, branch, scope) as { evidence: string } | undefined;
      return row && parse<SonarEvidence>(row.evidence);
    });
  }

  get(id: string) {
    return this.read(() => {
      const row = this.db.prepare("SELECT state FROM jobs WHERE id=?").get(id) as { state: string } | undefined;
      return row && parse<Job>(row.state);
    });
  }
  enqueue(job: Job) {
    this.db.prepare("INSERT OR IGNORE INTO jobs(id,status,created,state) VALUES (?,?,?,?)")
      .run(job.id, job.status, job.createdAt, JSON.stringify(job));
    return this.get(job.id)!;
  }
  claim(excluded: ReadonlySet<string>, onlyId?: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db.prepare("SELECT id,state,owner FROM jobs WHERE status IN ('queued','running') ORDER BY created,id").all() as
        { id: string; state: string; owner: number | null }[];
      const row = rows.find(row => (onlyId ? row.id === onlyId : !parse<Job>(row.state).scheduled) &&
        !excluded.has(row.id) && (row.owner === null || killed(row.owner)));
      if (!row) { this.db.exec("COMMIT"); return; }
      const job = parse<Job>(row.state);
      job.status = "running";
      job.startedAt ??= now();
      job.executions++;
      this.db.prepare("UPDATE jobs SET owner=? WHERE id=?").run(process.pid, job.id);
      this.save(job);
      this.db.exec("COMMIT");
      return job;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  save(job: Job) {
    job.updatedAt = now();
    const clearOwner = terminal(job.status) || job.status === "queued";
    const result = this.db.prepare("UPDATE jobs SET status=?,state=?,owner=? WHERE id=? AND owner=?")
      .run(job.status, JSON.stringify(job), clearOwner ? null : process.pid, job.id, process.pid);
    if (result.changes !== 1) throw new Error("Workflow ownership lost.");
  }
  evidence(job: Job, evidence?: Evidence): Evidence | undefined {
    if (evidence) {
      const result = this.db.prepare("UPDATE jobs SET evidence=? WHERE id=? AND owner=?")
        .run(JSON.stringify(evidence), job.id, process.pid);
      if (result.changes !== 1) throw new Error("Workflow ownership lost.");
      return evidence;
    }
    return this.read(() => {
      const row = this.db.prepare("SELECT evidence FROM jobs WHERE id=?").get(job.id) as { evidence: string | null } | undefined;
      return row?.evidence ? parse<Evidence>(row.evidence) : undefined;
    });
  }
  record(job: Job, entry: Omit<Activity, "at">) {
    const event = { at: now(), ...entry };
    job.activity.push(event);
    this.save(job);
    try {
      appendFileSync(join(this.root, "events.jsonl"), JSON.stringify({ jobId: job.id, ...event }) + "\n", { mode: 0o600 });
    } catch { /* SQLite activity is the authoritative journal. */ }
  }
  async writeMemory<T extends Stage>(job: Job, stage: T, value: Handoffs[T], signal: AbortSignal) {
    const record = await this.memory(job).put({ scope: "session", sessionId: job.id, kind: "episodic",
      content: JSON.stringify(value), tags: [stage, "archpilot-workflow"], importance: 1 }, { signal, lockTimeoutMs: 2000 });
    return record.id;
  }
  async handoffs(job: Job): Promise<Partial<Handoffs>> {
    const store = this.memory(job);
    const result: Partial<Handoffs> = {};
    for (const stage of ["auditor", "strategist", "guardian"] as const) {
      const id = job.memory[stage];
      if (id === undefined) continue;
      // This is a host read from a per-job store, not an agent recall query.
      const record = await store.get(id);
      if (record?.scope !== "session" || record.sessionId !== job.id || !record.tags.includes(stage)) {
        throw new Error("Checkpoint handoff is unavailable.");
      }
      Object.assign(result, { [stage]: parse(record.content) });
    }
    return result;
  }
  memory(job: Job) { return new FileMemoryStore(join(this.root, `${job.id}.memory.json`), { readLog: false, selector: null }); }
  close() { this.db.close(); }
}