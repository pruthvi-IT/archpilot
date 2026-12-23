import React, { useState } from "react";
import { AlertCircle, CheckCircle2, Clock, Loader2, Play, RotateCcw, Search, XCircle } from "lucide-react";
import { COMMIT_SHA_PATTERN, validateRepositoryAlias } from "../api/client";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { useConsole } from "../context/ConsoleContext";
import { formatLocalTimestamp } from "../workflowPresentation";

const PIPELINE_STAGES = [
  { id: "input", label: "Input" },
  { id: "scan", label: "Scan" },
  { id: "auditor", label: "Architecture Auditor" },
  { id: "strategist", label: "Refactoring Strategist" },
  { id: "tirion", label: "Tirion Worker" },
  { id: "guardian", label: "Verification Guardian" },
  { id: "final", label: "Final Report" }
] as const;

export function ActivityPage() {
  const {
    dataMode,
    inventory,
    workflowStatus,
    handoffs,
    workflowLoading,
    workflowDispatching,
    workflowError,
    activeJobId,
    workflowHistory,
    jobProvenance,
    setActiveJobId,
    runWorkflow
  } = useConsole();

  const [repoInput, setRepoInput] = useState(inventory?.repository.alias ?? "shop");
  const [commitInput, setCommitInput] = useState(inventory?.repository.commit ?? "");
  const [approveModelEvidence, setApproveModelEvidence] = useState(false);
  const [lookupJobId, setLookupJobId] = useState("");
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const loadSavedJob = (id: string) => {
    setLookupError(null);
    setLookupJobId(id);
    setActiveJobId(id);
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setDispatchError(null);
    try {
      const safeRepo = validateRepositoryAlias(repoInput);
      if (!COMMIT_SHA_PATTERN.test(commitInput.trim())) {
        throw new Error("Workflow requires an immutable 40-character commit SHA.");
      }
      if (!approveModelEvidence) {
        throw new Error("Explicit operator approval (approveModelEvidence) is required to submit evidence to the model.");
      }
      await runWorkflow({
        repository: safeRepo,
        commit: commitInput.trim(),
        approveModelEvidence
      });
    } catch (err) {
      setDispatchError(err instanceof Error ? err.message : "Failed to start workflow.");
    }
  };

  const handleLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = lookupJobId.trim();
    if (!/^[a-f0-9]{64}$/.test(trimmed)) {
      setLookupError("Job ID must be a 64-character hex digest.");
      return;
    }
    loadSavedJob(trimmed);
  };

  const recoveryEvents = workflowStatus?.activity.filter(
    (a) => a.event === "job.resumed" || a.event === "job.interrupted" || a.event === "workflow.step.retrying"
  ) ?? [];
  const latestStepEvents = new Map(workflowStatus?.activity
    .filter(a => a.event.startsWith("workflow.step."))
    .map(a => [a.node, a.event]));

  return (
    <div className="space-y-6">
      {dataMode === "live" && <Card><CardHeader><CardTitle>Persisted workflow history</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {workflowHistory === null ? <p>Workflow history unavailable.</p> : workflowHistory.length === 0 ? <p>No approved workflows recorded.</p> :
            workflowHistory.map(job => <div key={job.jobId} className="flex flex-wrap items-center gap-2">
              <Button type="button" variant={activeJobId === job.jobId ? "default" : "outline"} size="sm"
                aria-pressed={activeJobId === job.jobId} onClick={() => loadSavedJob(job.jobId)}>
                {job.repository} @ {job.commit.slice(0, 10)}
              </Button>
              <Badge variant="outline">{job.status}</Badge><ProvenanceBadge provenance={job.provenance} />
            </div>)}
        </CardContent></Card>}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Dispatch Omega Architecture Workflow</CardTitle>
            <CardDescription>
              Start a durable multi-agent review on a pinned commit SHA. Model evidence submission requires explicit approval.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleDispatch} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="wf-repo" className="font-medium text-[var(--text-secondary)]">
                    Approved Repository
                  </label>
                  <Input
                    id="wf-repo"
                    value={repoInput}
                    onChange={(e) => setRepoInput(e.target.value)}
                    placeholder="shop"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="wf-commit" className="font-medium text-[var(--text-secondary)]">
                    Pinned 40-char Commit SHA
                  </label>
                  <Input
                    id="wf-commit"
                    value={commitInput}
                    onChange={(e) => setCommitInput(e.target.value)}
                    placeholder="40-hex commit SHA"
                    className="font-mono"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={approveModelEvidence}
                  onChange={(e) => setApproveModelEvidence(e.target.checked)}
                  className="h-4 w-4 rounded"
                />
                <span className="text-[var(--text-primary)]">
                  Approve sanitized architecture evidence submission to Gemini (`approveModelEvidence`)
                </span>
              </label>

              <div className="flex items-center justify-between pt-1">
                {inventory && (
                  <button
                    type="button"
                    onClick={() => {
                      setRepoInput(inventory.repository.alias);
                      setCommitInput(inventory.repository.commit);
                    }}
                    className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                  >
                    Fill from active scan
                  </button>
                )}
                <Button type="submit" size="sm" disabled={workflowDispatching || workflowLoading || dataMode === "preview"}>
                  {workflowDispatching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  <span>Run Workflow</span>
                </Button>
              </div>
              {dispatchError && <p role="alert" className="text-red-600 dark:text-red-400">{dispatchError}</p>}
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Inspect Workflow by Job ID</CardTitle>
            <CardDescription>Load saved workflow evidence by 64-character job ID. Read-only; no model approval required.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <form onSubmit={handleLookup} className="flex gap-2">
              <Input
                aria-label="Workflow Job ID"
                value={lookupJobId}
                onChange={(e) => setLookupJobId(e.target.value)}
                placeholder="64-character hex jobId..."
                className="font-mono text-xs"
              />
              <Button type="submit" variant="outline" size="sm" disabled={dataMode === "preview"}>
                <Search className="h-3.5 w-3.5" />
                <span>Load</span>
              </Button>
            </form>
            {activeJobId && (
              <div className="text-xs text-[var(--text-muted)] font-mono truncate">
                Active Job: {activeJobId}
              </div>
            )}
            {workflowLoading && <p role="status" className="text-xs">Loading saved workflow…</p>}
            {(lookupError || workflowError) && (
              <div role="alert" className="flex items-center gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-600 dark:text-red-400">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{lookupError ?? workflowError}</span>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Omega Pipeline Stages */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Omega Workflow Pipeline</CardTitle>
              <CardDescription>Execution stages, handoff receipts, and checkpoint recovery</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <ProvenanceBadge provenance={jobProvenance} />
              {workflowStatus && (
                <Badge
                  variant={
                    workflowStatus.status === "succeeded"
                      ? "success"
                      : workflowStatus.status === "failed"
                        ? "danger"
                        : "info"
                  }
                >
                  {workflowStatus.status}
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-7">
            {PIPELINE_STAGES.map((stage, index) => {
              const completed = workflowStatus?.completedSteps.includes(stage.id) ?? false;
              const isNext = workflowStatus?.nextSteps.includes(stage.id) ?? false;
              const failedAtStage = !completed && latestStepEvents.get(stage.id) === "workflow.step.failed";
              const skippedTirion = stage.id === "tirion" && workflowStatus && !completed && workflowStatus.refactoringStatus === "not_approved";

              return (
                <div
                  key={stage.id}
                  className={`rounded-md border p-3 text-xs space-y-1.5 ${
                    failedAtStage
                      ? "border-red-500/50 bg-red-500/10"
                      : completed
                        ? "border-emerald-500/40 bg-emerald-500/5"
                        : isNext
                          ? "border-sky-500/50 bg-sky-500/10"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/40"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">0{index + 1}</span>
                    {failedAtStage ? (
                      <XCircle className="h-3.5 w-3.5 text-red-500" />
                    ) : completed ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                  </div>
                  <div className="font-semibold text-[var(--text-primary)]">{stage.label}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {failedAtStage
                      ? "Failed"
                      : completed
                        ? "Completed"
                        : skippedTirion
                          ? "Not approved"
                          : isNext
                            ? "Pending / Active"
                            : "Waiting"}
                  </div>
                </div>
              );
            })}
          </div>

          {workflowStatus && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 text-xs">
              <div className="rounded-md border border-[var(--border-subtle)] p-4 space-y-2">
                <div className="font-semibold text-[var(--text-primary)]">Structured Handoffs &amp; Checkpoint</div>
                <div className="grid grid-cols-2 gap-2 text-[var(--text-secondary)]">
                  <div>Checkpoint ID: <span className="font-mono">{handoffs?.checkpointId ?? "—"}</span></div>
                  <div>Executions: <span className="font-mono">{workflowStatus.executions}</span></div>
                  <div>Model Requests: <span className="font-mono">{workflowStatus.modelRequests.length} / {workflowStatus.requestBudget}</span></div>
                  <div>Failure Code: <span className="font-mono text-red-500">{workflowStatus.failure ?? "None"}</span></div>
                </div>
                {handoffs?.handoffs && (
                  <div className="pt-2 space-y-1 text-[var(--text-secondary)]">
                    <div>Auditor Focus: <span className="font-mono">{handoffs.handoffs.auditor?.focus.join(", ") || "—"}</span></div>
                    <div>Strategist Plans: <span className="font-mono">{handoffs.handoffs.strategist?.plans.length ?? 0}</span></div>
                    <div>Guardian Reviews: <span className="font-mono">{handoffs.handoffs.guardian?.reviews.length ?? 0}</span></div>
                  </div>
                )}
              </div>

              <div className="rounded-md border border-[var(--border-subtle)] p-4 space-y-2">
                <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <RotateCcw className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Checkpoint Recovery Events ({recoveryEvents.length})</span>
                </div>
                {recoveryEvents.length === 0 ? (
                  <div className="text-[var(--text-muted)]">No interruptions or checkpoint recoveries recorded.</div>
                ) : (
                  <ul className="space-y-1 font-mono text-[11px]">
                    {recoveryEvents.map((ev, i) => (
                      <li key={i} className="text-[var(--text-secondary)]">
                        [<time dateTime={ev.at}>{formatLocalTimestamp(ev.at)}</time>] {ev.event} {ev.node ? `(${ev.node})` : ""}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* Event Timeline */}
          {workflowStatus && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">Execution Timeline</div>
              <div className="max-h-72 overflow-y-auto rounded-md border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)] text-xs">
                {workflowStatus.activity.map((item, idx) => (
                  <div key={idx} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        <time dateTime={item.at}>{formatLocalTimestamp(item.at)}</time>
                      </span>
                      <span className="font-mono font-medium text-[var(--text-primary)]">{item.event}</span>
                      {item.node && <Badge variant="secondary">{item.node}</Badge>}
                      {item.code && <Badge variant="danger">{item.code}</Badge>}
                    </div>
                    {(item.traceId || item.toolId) && (
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        receipt: {(item.traceId ?? item.toolId)?.slice(0, 12)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
