import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { runDueOmegaDurableTaskSchedules } from "@future-agi/omega-core";
import { githubHead } from "../architecture/github.js";
import { localHead } from "../architecture/local.js";
import { ScanError, shaPattern, validRevision, type ApprovedSource } from "../architecture/snapshot.js";
import type { AppConfig } from "../config.js";
import { sourceId, type ArchitectureWorkflows } from "./service.js";

const day = 86_400_000;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const snapshotKey = (alias: string, source: ApprovedSource | undefined, commit: string) => digest([alias, source, commit]);
const now = () => new Date().toISOString();
// Daily ticks use a stable UTC day boundary so Task Scheduler start jitter cannot skip a night.
const dailySlot = (at: string) => `${at.slice(0, 10)}T00:00:00.000Z`;
const finished = (status: string) => ["succeeded", "incomplete", "failed"].includes(status);
export type ShiftSettings = { branches: Record<string, string>; durationMs: number; pollMs: number; maxJobs: number; headRetryLimit: number };
type Snapshot = { key: string; alias: string; commit: string; jobId?: string; status: string; failure?: string };
type Event = { at: string; kind: string; alias?: string; code?: string };
type SourceBindings = Record<string, string | null>;
type Shift = { key: string; epoch: string; binding: string; sourceIds?: SourceBindings; startedAt: string; plannedEndAt: string; endedAt?: string;
  state: "running" | "paused" | "finished"; snapshots: Snapshot[]; events: Event[]; failures: Record<string, number> };

function latestShift(db: DatabaseSync) {
  return db.prepare("SELECT state,owner FROM shifts ORDER BY active DESC,started DESC LIMIT 1").get() as
    { state: string; owner: number | null } | undefined;
}

export function readLatestShift(root: string, includeReport: boolean, approved: ReadonlyMap<string, ApprovedSource>) {
  const path = join(root, "shifts.sqlite");
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = latestShift(db);
    if (!row) return null;
    const shift = JSON.parse(row.state) as Shift;
    const { state, startedAt, plannedEndAt, endedAt } = shift;
    const matchesSource = (alias: string) => {
      const source = approved.get(alias);
      return Boolean(source && shift.sourceIds?.[alias] === sourceId(source));
    };
    // Even legacy snapshots have a source-bound key. Alias-only legacy events do not.
    const snapshots = shift.snapshots.filter(job => {
      const source = approved.get(job.alias);
      return source && job.key === snapshotKey(job.alias, source, job.commit) && (!shift.sourceIds || matchesSource(job.alias));
    }).map(({ alias, commit, jobId, status, failure }) => ({ alias, commit, jobId, status, failure }));
    const visibleEvents = shift.events.filter(event => event.alias === undefined ? event.kind.startsWith("shift.") : matchesSource(event.alias));
    const events = visibleEvents.slice(-200).map(({ at, kind, alias, code }) => ({ at, kind, alias, code }));
    const status = { state, startedAt, plannedEndAt, endedAt, mode: "read_only_analysis" as const, tirion: "not_dispatched" as const, snapshots, events,
      elapsedMs: Math.max(0, Date.parse(endedAt ?? now()) - Date.parse(startedAt)) };
    if (!includeReport) return status;
    // Saved totals cover the entire shift, including sources with no snapshot (e.g. failed HEAD lookups).
    const aliases = Object.keys(shift.sourceIds ?? {});
    if (state !== "finished" || !aliases.length || !aliases.every(matchesSource) ||
        snapshots.length !== shift.snapshots.length || visibleEvents.length !== shift.events.length) return null;
    const saved = db.prepare("SELECT report FROM reports WHERE key=?").get(shift.key)?.report;
    if (typeof saved !== "string") return null;
    const { distinctFindings, distinctReviewReadyPlans, modelRequestsUsed, modelRequestCeiling } = JSON.parse(saved) as
      Awaited<ReturnType<ShiftRunner["report"]>> & {};
    return { ...status, distinctFindings, distinctReviewReadyPlans, modelRequestsUsed, modelRequestCeiling };
  } finally { db.close(); }
}

type WorkflowPort = Pick<ArchitectureWorkflows, "scheduleSnapshot" | "runScheduled" | "status" | "report" | "interrupt">;
export type ShiftDependencies = { workflow: WorkflowPort; head?: typeof resolveHead };

export function shiftSettings(config: AppConfig, env = process.env): ShiftSettings {
  let branches: unknown;
  try { branches = JSON.parse(env.ARCHPILOT_SHIFT_BRANCHES ?? "{}"); } catch { throw new Error("Invalid shift branches JSON."); }
  if (!branches || typeof branches !== "object" || Array.isArray(branches)) throw new Error("Invalid shift branches.");
  const entries = Object.entries(branches);
  if (!entries.length || entries.length > 8 || entries.some(([alias, branch]) => !config.workflow.aliases.has(alias) ||
      typeof branch !== "string" || shaPattern.test(branch) || !validRevision(branch))) throw new Error("Shift requires approved repository aliases and branch names.");
  function setting(name: string, fallback: number, min: number, max: number) {
    const raw = env[name];
    if (raw === undefined) return fallback;
    const number = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isInteger(number) || number < min || number > max) throw new Error(`Invalid ${name}.`);
    return number;
  }
  return { branches: Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b))),
    durationMs: setting("ARCHPILOT_SHIFT_HOURS", 6, 6, 24) * 3_600_000,
    pollMs: setting("ARCHPILOT_SHIFT_POLL_SECONDS", 300, 30, 3600) * 1000,
    maxJobs: setting("ARCHPILOT_SHIFT_MAX_JOBS", 8, 1, 32), headRetryLimit: setting("ARCHPILOT_SHIFT_HEAD_RETRIES", 3, 1, 10) };
}

async function resolveHead(config: AppConfig, alias: string, branch: string, signal: AbortSignal) {
  const source = config.architecture.sources.get(alias);
  if (!source || !config.workflow.aliases.has(alias)) throw new ScanError("SOURCE_UNAVAILABLE");
  return source.kind === "local" ? localHead(source.path, branch) : githubHead(source.slug, branch, signal);
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export class ShiftRunner {
  private readonly db: DatabaseSync;
  private readonly binding: string;
  private readonly sourceIds: SourceBindings;
  constructor(private readonly config: AppConfig, private readonly settings: ShiftSettings, private readonly deps: ShiftDependencies) {
    // ArchitectureWorkflows opens and validates the same private root before the CLI constructs this runner.
    this.db = new DatabaseSync(join(config.workflow.root, "shifts.sqlite"));
    this.db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS shifts (key TEXT PRIMARY KEY, started TEXT NOT NULL, active INTEGER NOT NULL, owner INTEGER, state TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_shift ON shifts(active) WHERE active=1;
      CREATE TABLE IF NOT EXISTS snapshots (key TEXT PRIMARY KEY, shift_key TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reports (key TEXT PRIMARY KEY, report TEXT NOT NULL);`);
    this.binding = digest([settings, config.gemini.model, config.workflow.requestBudget, config.workflow.timeoutMs,
      Object.keys(settings.branches).map(alias => [alias, config.architecture.sources.get(alias), config.architecture.policies.get(alias)?.id,
        config.sonar.targets.get(alias)])]);
    this.sourceIds = Object.fromEntries(Object.keys(settings.branches).map(alias => {
      const source = config.architecture.sources.get(alias);
      return [alias, source ? sourceId(source) : null];
    }));
  }
  private latest() {
    return latestShift(this.db);
  }
  status() {
    const row = this.latest();
    return row ? this.project(JSON.parse(row.state) as Shift) : null;
  }
  private project(shift: Shift) {
    const { binding: _binding, sourceIds: _sourceIds, ...state } = shift;
    return { ...state, mode: "read_only_analysis", tirion: "not_dispatched",
      elapsedMs: Math.max(0, Date.parse(shift.endedAt ?? now()) - Date.parse(shift.startedAt)),
      snapshots: shift.snapshots.map(({ key: _key, ...job }) => job) };
  }
  private save(shift: Shift) {
    const release = shift.state !== "running";
    const changed = this.db.prepare("UPDATE shifts SET active=?,owner=?,state=? WHERE key=? AND owner=?")
      .run(shift.state === "finished" ? 0 : 1, release ? null : process.pid, JSON.stringify(shift), shift.key, process.pid);
    if (changed.changes !== 1) throw new Error("Shift ownership lost.");
  }
  private event(shift: Shift, kind: string, alias?: string, code?: string) {
    shift.events.push({ at: now(), kind, alias, code });
  }

  private async claim(resumeOnly: boolean) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.latest();
      let shift = row && JSON.parse(row.state) as Shift;
      if (shift && shift.state !== "finished") {
        if (row!.owner !== null && alive(row!.owner)) throw new Error("SHIFT_ALREADY_RUNNING");
        if (shift.binding !== this.binding) throw new Error("SHIFT_APPROVAL_OR_SETTINGS_CHANGED");
        // An unchanged full binding proves all original sources for an older, resumable shift.
        shift.sourceIds ??= this.sourceIds;
        this.db.prepare("UPDATE shifts SET owner=? WHERE key=?").run(process.pid, shift.key);
        shift.state = "running";
        this.event(shift, "shift.resumed");
        this.save(shift);
      } else if (resumeOnly) {
        shift = undefined;
      } else {
        const last = shift;
        shift = undefined;
        await runDueOmegaDurableTaskSchedules({ now: dailySlot(now()), schedules: [{ scheduleId: "archpilot-nightly", taskId: "architecture-shift",
          cadence: "interval", intervalMs: day, lastRunAt: last && dailySlot(last.startedAt), lastEpochId: last?.epoch }], queue: {
          queueDueTask: async (plan, { scheduleRunKey }) => {
            const startedAt = now();
            const next: Shift = { key: scheduleRunKey, epoch: plan.nextEpochId, binding: this.binding, sourceIds: this.sourceIds, startedAt,
              plannedEndAt: new Date(Date.parse(startedAt) + this.settings.durationMs).toISOString(), state: "running", snapshots: [], events: [], failures: {} };
            this.event(next, "shift.started", undefined, plan.dueReason);
            const result = this.db.prepare("INSERT OR IGNORE INTO shifts VALUES (?,?,1,?,?)")
              .run(next.key, next.startedAt, process.pid, JSON.stringify(next));
            if (result.changes === 1) shift = next;
            return result.changes === 1;
          }
        } });
      }
      this.db.exec("COMMIT");
      return shift;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private reserve(shift: Shift, alias: string, commit: string) {
    const key = snapshotKey(alias, this.config.architecture.sources.get(alias), commit);
    if (shift.snapshots.some(job => job.key === key)) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const added = this.db.prepare("INSERT OR IGNORE INTO snapshots VALUES (?,?)").run(key, shift.key);
      if (added.changes === 1) {
        shift.snapshots.push({ key, alias, commit, status: "reserved" });
        this.event(shift, "snapshot.reserved", alias);
        this.save(shift);
      }
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private async process(shift: Shift, signal: AbortSignal) {
    for (const snap of shift.snapshots) {
      if (signal.aborted) return;
      if (finished(snap.status)) continue;
      if (!snap.jobId) {
        const job = this.deps.workflow.scheduleSnapshot(snap.alias, snap.commit);
        snap.jobId = job.jobId;
        snap.status = job.status;
        this.event(shift, "snapshot.bound", snap.alias, job.status);
        this.save(shift);
      }
      if (!finished(snap.status)) await this.deps.workflow.runScheduled(snap.jobId);
      const status = this.deps.workflow.status(snap.jobId);
      snap.failure = status.failure;
      snap.status = status.status;
      this.event(shift, "snapshot.progress", snap.alias, status.status);
      this.save(shift);
    }
  }

  async run(stop: AbortSignal, resumeOnly = false) {
    const shift = await this.claim(resumeOnly);
    if (!shift) return null;
    const deadline = AbortSignal.timeout(Math.max(0, Date.parse(shift.plannedEndAt) - Date.now()));
    const signal = AbortSignal.any([stop, deadline]);
    const interrupt = () => this.deps.workflow.interrupt();
    signal.addEventListener("abort", interrupt, { once: true });
    try {
      while (!signal.aborted && Date.now() < Date.parse(shift.plannedEndAt)) {
        this.event(shift, "shift.poll");
        this.save(shift);
        await this.process(shift, signal);
        for (const [alias, branch] of Object.entries(this.settings.branches)) {
          if (signal.aborted || shift.snapshots.length >= this.settings.maxJobs) break;
          if ((shift.failures[alias] ?? 0) >= this.settings.headRetryLimit) continue;
          try {
            const commit = await (this.deps.head ?? resolveHead)(this.config, alias, branch, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
            if (signal.aborted) break;
            if (!shaPattern.test(commit)) throw new ScanError("SOURCE_UNAVAILABLE");
            shift.failures[alias] = 0;
            this.reserve(shift, alias, commit);
          } catch (error) {
            if (signal.aborted) break;
            shift.failures[alias] = (shift.failures[alias] ?? 0) + 1;
            this.event(shift, "snapshot.head_failed", alias, error instanceof ScanError ? error.code : "SOURCE_UNAVAILABLE");
            if (shift.failures[alias] === this.settings.headRetryLimit) this.event(shift, "snapshot.head_retry_limit", alias);
            this.save(shift);
          }
        }
        await this.process(shift, signal);
        if (!signal.aborted) await delay(this.settings.pollMs, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
      }
      if (Date.now() >= Date.parse(shift.plannedEndAt)) {
        shift.endedAt = now();
        shift.state = "finished";
        this.event(shift, "shift.finished");
      } else {
        shift.state = "paused";
        this.event(shift, "shift.paused");
      }
    } catch (error) {
      shift.state = "paused";
      this.event(shift, "shift.error");
      throw error;
    } finally {
      signal.removeEventListener("abort", interrupt);
      this.save(shift);
    }
    if (shift.state === "finished") await this.report(shift.key);
    return this.project(shift);
  }

  async report(key?: string) {
    const row = key ? this.db.prepare("SELECT state FROM shifts WHERE key=?").get(key) : this.latest();
    if (!row || typeof row.state !== "string") return null;
    const shift = this.project(JSON.parse(row.state) as Shift);
    const saved = this.db.prepare("SELECT report FROM reports WHERE key=?").get(shift.key);
    if (typeof saved?.report === "string") return JSON.parse(saved.report) as Awaited<ReturnType<ShiftRunner["buildReport"]>>;
    const report = await this.buildReport(shift);
    if (shift.state === "finished") this.db.prepare("INSERT OR IGNORE INTO reports VALUES (?,?)").run(shift.key, JSON.stringify(report));
    return report;
  }
  private async buildReport(shift: ReturnType<ShiftRunner["project"]>) {
    const seen = new Set<string>();
    const drafts = new Set<string>();
    const snapshots = [];
    let modelRequestsUsed = 0;
    for (const job of shift.snapshots) {
      if (!job.jobId) { snapshots.push(job); continue; }
      const status = this.deps.workflow.status(job.jobId);
      const report = finished(status.status) ? await this.deps.workflow.report(job.jobId) : null;
      modelRequestsUsed += status.modelRequests.length;
      for (const finding of [...(report?.confirmedViolations ?? []), ...(report?.advisories ?? [])]) {
        seen.add(`${job.alias}:${finding.fingerprint}`);
      }
      for (const recommendation of report?.prioritizedRecommendations ?? []) {
        drafts.add(`${job.alias}:${recommendation.findingId}:${recommendation.action}`);
      }
      snapshots.push({ ...job, workflow: status, report });
    }
    return { ...shift, snapshots, distinctFindings: seen.size, distinctReviewReadyPlans: drafts.size,
      modelRequestsUsed,
      modelRequestCeiling: this.settings.maxJobs * this.config.workflow.requestBudget,
      approvals: ["Review blocked maintenance drafts; no repository modifications were dispatched.",
        "Independently verify any future candidate before applying it."] };
  }
  close() { this.db.close(); }
}
