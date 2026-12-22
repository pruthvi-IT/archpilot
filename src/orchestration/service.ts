import { createHash } from "node:crypto";
import { defaultPolicy } from "../architecture/policy.js";
import { scanArchitecture } from "../architecture/service.js";
import { shaPattern, type ApprovedSource } from "../architecture/snapshot.js";
import type { AppConfig } from "../config.js";
import { executeWorkflow, workflowId, type EngineDependencies } from "./engine.js";
import { morningReport, plannedTasks } from "./report.js";
import { RunStore, type Failure, type Job } from "./store.js";
import { WorkflowRequestError } from "./workflow-error.js";

const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
export const sourceId = (source: ApprovedSource) => digest(source);
const maxExecutions = 4;
const terminal = (job: Job) => job.status === "succeeded" || job.status === "incomplete" || job.status === "failed";

export function workflowStatus(job: Job) {
  return { jobId: job.id, status: job.status, repository: job.repository, commit: job.commit, policyId: job.policyId,
    model: job.model, requestBudget: job.requestBudget, executions: job.executions, createdAt: job.createdAt, updatedAt: job.updatedAt,
    startedAt: job.startedAt, endedAt: job.endedAt, failure: job.failure, modelRequests: job.requests, taskIds: job.taskIds,
    workflowRunId: job.workflowRunId, workflowTraceId: job.workflowTraceId,
    provenance: job.refactoringApproved ? "synthetic_fixture" as const : "live_repository" as const,
    refactoringStatus: job.proposal?.status ?? (job.refactoringApproved ? "queued" : "not_approved"),
    completedSteps: job.checkpoint?.completedNodeIds ?? [], nextSteps: job.checkpoint?.nextNodeIds ?? [], activity: job.activity };
}

export class ArchitectureWorkflows {
  private readonly store: RunStore;
  private readonly shutdown = new AbortController();
  private busy?: Promise<void>;
  private readonly deps: EngineDependencies;
  constructor(private readonly config: AppConfig, dependencies: Partial<EngineDependencies> = {}, private readonly onError = () => {}, private readonly readOnly = false) {
    this.store = new RunStore(config.workflow.root, [...config.architecture.sources.values()].flatMap(source => source.kind === "local" ? [source.path] : []), readOnly);
    this.deps = { scan: scanArchitecture, request: globalThis.fetch, ...dependencies };
  }

  start(repository: string, commit: string, approved: boolean, approveSyntheticRefactoring = false) {
    const job = this.enqueue(repository, commit, approved, approveSyntheticRefactoring);
    this.resumePending();
    return workflowStatus(job);
  }
  scheduleSnapshot(repository: string, commit: string) { return workflowStatus(this.enqueue(repository, commit, true, false, true)); }
  async runScheduled(id: string) {
    if (this.readOnly || this.busy || this.shutdown.signal.aborted) return;
    const pending = this.store.get(id);
    if (!pending?.scheduled || pending.requestBudget !== this.config.workflow.requestBudget) {
      throw new Error("Scheduled workflow approval or request budget changed.");
    }
    const job = this.store.claim(new Set(), id);
    if (!job) return;
    this.busy = this.run(job).finally(() => { this.busy = undefined; });
    await this.busy;
  }
  private enqueue(repository: string, commit: string, approved: boolean, approveSyntheticRefactoring: boolean, scheduled = false) {
    if (this.readOnly) throw new WorkflowRequestError(503, "WORKFLOW_NOT_CONFIGURED");
    if (!shaPattern.test(commit)) throw new WorkflowRequestError(400, "IMMUTABLE_COMMIT_REQUIRED");
    const source = this.config.architecture.sources.get(repository);
    if (!source) throw new WorkflowRequestError(404, "REPOSITORY_NOT_APPROVED");
    if (!approved || !this.config.workflow.aliases.has(repository)) throw new WorkflowRequestError(403, "MODEL_EVIDENCE_NOT_APPROVED");
    if (approveSyntheticRefactoring && !this.deps.refactoring?.admits(source, commit)) {
      throw new WorkflowRequestError(403, "SYNTHETIC_REFACTORING_NOT_APPROVED");
    }
    if (!this.config.gemini.apiKey) throw new WorkflowRequestError(503, "WORKFLOW_MODEL_NOT_CONFIGURED");
    const policy = this.policy(repository);
    const model = this.config.gemini.model;
    const binding = sourceId(source);
    const sonarBinding = this.config.sonar.targets.get(repository);
    const id = digest([workflowId, repository, binding, commit, policy.id, model, ...(approveSyntheticRefactoring ? ["synthetic-refactoring-v1"] : []),
      ...(sonarBinding ? [sonarBinding] : []), ...(scheduled ? ["scheduled-v1", this.config.workflow.requestBudget, this.config.workflow.timeoutMs] : [])]);
    const now = new Date().toISOString();
    return this.store.enqueue({ id, repository, commit, model, policyId: policy.id, sourceId: binding,
      requestBudget: this.config.workflow.requestBudget, timeoutMs: this.config.workflow.timeoutMs, status: "queued", createdAt: now,
      updatedAt: now, executions: 0, memory: {}, activity: [{ at: now, event: "job.model_evidence_approved" }], requests: [], taskIds: [],
      ...(approveSyntheticRefactoring && { refactoringApproved: true }), ...(scheduled && { scheduled: true }), sonarBinding });
  }
  latestSonarEvidence(repository: string) {
    const source = this.config.architecture.sources.get(repository);
    const binding = this.config.sonar.targets.get(repository);
    if (source && binding) return this.store.latestSonarEvidence(repository, sourceId(source), binding);
  }
  history() {
    const bindings = Object.fromEntries([...this.config.architecture.sources].map(([alias, source]) => [alias, sourceId(source)]));
    return this.store.recent(JSON.stringify(bindings)).map(({ id, repository, commit, status, createdAt, updatedAt, refactoringApproved }) =>
      ({ jobId: id, repository, commit, status, createdAt, updatedAt, provenance: refactoringApproved ? "synthetic_fixture" : "live_repository" }));
  }
  status(id: string) { return workflowStatus(this.get(id)); }
  async handoffs(id: string) {
    const job = this.get(id);
    const handoffs = await this.store.handoffs(job);
    return { jobId: id, commit: job.commit, checkpointId: job.checkpoint?.id, memoryIds: job.memory, handoffs };
  }
  async proposals(id: string) {
    const job = this.get(id);
    return { jobId: id, commit: job.commit, status: workflowStatus(job).refactoringStatus, proposal: job.proposal ?? null,
      blockedDrafts: plannedTasks(job, this.store.evidence(job), await this.store.handoffs(job)) };
  }
  async report(id: string) {
    const job = this.get(id);
    if (!terminal(job)) throw new WorkflowRequestError(409, "WORKFLOW_NOT_FINISHED");
    return morningReport(job, this.store.evidence(job), await this.store.handoffs(job));
  }
  private get(id: string) {
    const job = this.store.get(id);
    const source = job && this.config.architecture.sources.get(job.repository);
    if (!job || !source || sourceId(source) !== job.sourceId) throw new WorkflowRequestError(404, "WORKFLOW_NOT_FOUND");
    return job;
  }
  private policy(repository: string) { return this.config.architecture.policies.get(repository) ?? defaultPolicy; }

  resumePending() {
    if (this.readOnly || this.busy || this.shutdown.signal.aborted) return;
    this.busy = this.drain().catch(this.onError).finally(() => { this.busy = undefined; });
  }
  async wait() { await this.busy; }
  interrupt() { this.shutdown.abort(); }
  async close() {
    this.interrupt();
    await this.wait();
    this.store.close();
  }
  private async drain() {
    const seen = new Set<string>();
    while (!this.shutdown.signal.aborted) {
      const job = this.store.claim(seen);
      if (!job) break;
      seen.add(job.id);
      await this.run(job);
    }
  }
  private async run(job: Job) {
    this.store.record(job, { event: job.executions > 1 ? "job.resumed" : "job.started", attempt: job.executions });
    const source = this.config.architecture.sources.get(job.repository);
    const policy = this.policy(job.repository);
    const { apiKey, model } = this.config.gemini;
    const remaining = job.timeoutMs - (Date.now() - Date.parse(job.startedAt!));
    let failure: Failure | undefined;
    if (!source || !apiKey || !this.config.workflow.aliases.has(job.repository) || sourceId(source) !== job.sourceId ||
        job.policyId !== policy.id || job.model !== model || digest(job.sonarBinding ?? null) !== digest(this.config.sonar.targets.get(job.repository) ?? null) ||
        (job.refactoringApproved && !this.deps.refactoring?.admits(source, job.commit))) {
      failure = "APPROVAL_CHANGED";
    }
    else if (job.checkpoint?.phase === "finished" && job.memory.guardian) { /* Recover terminal publication without calling agents. */ }
    else if (job.checkpoint?.phase === "failed") failure = [...job.activity].reverse().find(entry => entry.code)?.code ?? "WORKFLOW_FAILED";
    else if (job.executions > maxExecutions) failure = "RESTART_LIMIT";
    else if (remaining <= 0) failure = "DEADLINE";
    else {
      const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(remaining)]);
      try { failure = await executeWorkflow(this.store, job, { source, policy, apiKey, signal, shutdown: this.shutdown.signal,
        gitExecutable: this.config.architecture.gitExecutable, sonarToken: this.config.sonar.token }, this.deps); }
      catch { failure = signal.aborted ? "DEADLINE" : "WORKFLOW_FAILED"; }
    }
    if (this.shutdown.signal.aborted && job.checkpoint?.phase !== "finished") {
      job.status = "queued";
      this.store.record(job, { event: "job.interrupted" });
      return;
    }
    const evidence = this.store.evidence(job);
    if (!failure) {
      try {
        const handoffs = await this.store.handoffs(job);
        if (!evidence || !handoffs.auditor || !handoffs.strategist || !handoffs.guardian) failure = "WORKFLOW_FAILED";
        else job.taskIds = plannedTasks(job, evidence, handoffs).map(task => task.id);
      } catch { failure = "WORKFLOW_FAILED"; }
    }
    if (job.proposal?.status === "running") job.proposal = { status: "interrupted" };
    job.failure = failure;
    job.status = failure ? "failed" : evidence?.status === "complete" ? "succeeded" : "incomplete";
    job.endedAt = new Date().toISOString();
    this.store.record(job, { event: `job.${job.status}`, code: failure });
  }
}
