import { Download, FileCheck2, ShieldAlert } from "lucide-react";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useConsole } from "../context/ConsoleContext";
import { ShiftOutcomes } from "../components/ShiftOutcomes";
import { formatLocalTimestamp, isTerminalWorkflow } from "../workflowPresentation";

const evidenceGapDetails: Readonly<Record<string, string>> = {
  INVENTORY_WARNINGS: "The repository inventory reported warnings, so some evidence may be missing or unreliable.",
  UNCLASSIFIED_FILES: "Some files could not be assigned to an architecture layer.",
  PARTIAL_DECLARATIONS: "Some source declarations were only partially parsed."
};

export function MorningReportPage() {
  const { dataMode, shiftReport, workflowHistory, activeJobId, setActiveJobId, workflowLoading, workflowError,
    morningReport, jobProvenance } = useConsole();
  const savedJobs = new Map<string, { alias: string; commit: string; status: string; inShift: boolean }>();
  for (const snapshot of shiftReport?.snapshots ?? []) {
    if (snapshot.jobId && isTerminalWorkflow(snapshot.status)) savedJobs.set(snapshot.jobId, { ...snapshot, inShift: true });
  }
  for (const job of workflowHistory ?? []) {
    if (isTerminalWorkflow(job.status) && !savedJobs.has(job.jobId)) {
      savedJobs.set(job.jobId, { alias: job.repository, commit: job.commit, status: job.status, inShift: false });
    }
  }

  const handleExport = () => {
    if (!morningReport) return;
    const sanitized = {
      ...morningReport,
      exportedAt: new Date().toISOString(),
      provenance: jobProvenance,
      note: "Sanitized ArchPilot morning handover report. Contains no credentials or raw private logs."
    };
    const blob = new Blob([JSON.stringify(sanitized, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `archpilot-morning-report-${morningReport.repository}-${morningReport.commit.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const recoveryEvents = morningReport?.agentActivity.filter(
    (a) => a.event === "job.resumed" || a.event === "job.interrupted" || a.event === "workflow.step.retrying"
  ) ?? [];

  return (
    <div className="space-y-6">
      {shiftReport && <Card>
        <CardHeader>
          <CardTitle>Persisted shift morning report</CardTitle>
          <CardDescription>
            Shift {shiftReport.state} · Started <time dateTime={shiftReport.startedAt}>{formatLocalTimestamp(shiftReport.startedAt)}</time>
            {shiftReport.endedAt && <> · Ended <time dateTime={shiftReport.endedAt}>{formatLocalTimestamp(shiftReport.endedAt)}</time></>}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <p className="font-semibold">{shiftReport.distinctFindings} distinct findings · {shiftReport.distinctReviewReadyPlans} review-ready plans · {shiftReport.modelRequestsUsed} / {shiftReport.modelRequestCeiling} model requests</p>
          <h3 className="font-semibold">Repository outcomes</h3>
          <ShiftOutcomes snapshots={shiftReport.snapshots} />
        </CardContent>
      </Card>}
      {dataMode === "live" && <Card>
        <CardHeader>
          <CardTitle>Morning Handover Report</CardTitle>
          <CardDescription>Switch between saved reports without dispatching a workflow.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-xs">
          <label htmlFor="saved-workflow" className="block font-semibold">Repository / saved workflow</label>
          <select id="saved-workflow" className="max-w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-2"
            value={activeJobId ?? ""} onChange={event => setActiveJobId(event.target.value || null)}>
            <option value="">Choose a saved workflow</option>
            {activeJobId && !savedJobs.has(activeJobId) && <option value={activeJobId}>Selected job {activeJobId.slice(0, 12)}…</option>}
            {[...savedJobs].map(([id, { alias, commit, status, inShift }]) => <option key={id} value={id}>
              {alias} @ {commit.slice(0, 10)} · Job {id.slice(0, 8)} · {status}{inShift ? " · This shift" : ""}
            </option>)}
          </select>
          {workflowLoading ? <p role="status">Loading saved workflow…</p> : workflowError ? <>
            <p role="alert" className="text-red-600 dark:text-red-400">{workflowError}</p>
            {activeJobId && <Button type="button" size="sm" variant="outline" onClick={() => setActiveJobId(activeJobId)}>Retry saved workflow</Button>}
          </> : !morningReport && <p>No terminal workflow morning report is currently loaded.</p>}
        </CardContent>
      </Card>}
      {morningReport && <>
      {/* Header Summary */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">{morningReport.title.trim() || "Architecture Morning Report"}</CardTitle>
              <CardDescription className="font-mono">
                {morningReport.repository} @ {morningReport.commit.slice(0, 12)} · Job {morningReport.jobId.slice(0, 12)}…
              </CardDescription>
              {morningReport.generatedAt && <CardDescription>
                Generated <time dateTime={morningReport.generatedAt}>{formatLocalTimestamp(morningReport.generatedAt)}</time>
              </CardDescription>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ProvenanceBadge provenance={jobProvenance} />
              <Badge variant={morningReport.status === "succeeded" ? "success" : "warning"}>
                {morningReport.status}
              </Badge>
              <Button variant="outline" size="sm" onClick={handleExport}>
                <Download className="h-3.5 w-3.5" />
                <span>Export Sanitized JSON</span>
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4 text-xs">
          <div className="rounded-md border border-[var(--border-subtle)] p-3">
            <div className="text-[var(--text-muted)]">Evidence Status</div>
            <div className="font-mono font-semibold mt-1">{morningReport.evidenceStatus}</div>
          </div>
          <div className="rounded-md border border-[var(--border-subtle)] p-3">
            <div className="text-[var(--text-muted)]">Confirmed / Advisories</div>
            <div className="font-mono font-semibold mt-1">
              {morningReport.confirmedViolations.length} / {morningReport.advisories.length}
            </div>
          </div>
          <div className="rounded-md border border-[var(--border-subtle)] p-3">
            <div className="text-[var(--text-muted)]">Review-Ready Plans</div>
            <div className="font-mono font-semibold mt-1">{morningReport.prioritizedRecommendations.length}</div>
          </div>
          <div className="rounded-md border border-[var(--border-subtle)] p-3">
            <div className="text-[var(--text-muted)]">Blocked Tirion Tasks</div>
            <div className="font-mono font-semibold mt-1">{morningReport.tirionTasks.length}</div>
          </div>
        </CardContent>
      </Card>

      {(morningReport.evidenceStatus !== "complete" || morningReport.evidenceGaps.length > 0) && <Card>
        <CardHeader>
          <CardTitle>Evidence {morningReport.evidenceStatus === "complete" ? "gaps" : morningReport.evidenceStatus}</CardTitle>
          <CardDescription>Available findings are shown, but the report does not establish a complete architecture assessment.</CardDescription>
        </CardHeader>
        <CardContent className="text-xs">
          {morningReport.evidenceGaps.length ? <ul className="list-disc space-y-2 pl-4">
            {morningReport.evidenceGaps.map(code => <li key={code}>
              <code>{code}</code> — {Object.hasOwn(evidenceGapDetails, code) ? evidenceGapDetails[code] : "Additional evidence gap recorded by this workflow."}
            </li>)}
          </ul> : <p>The saved report did not specify individual gaps.</p>}
        </CardContent>
      </Card>}

      {/* Remaining Developer Decisions & Outstanding */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldAlert aria-hidden="true" className="h-4 w-4 text-amber-500" />
            <span>Remaining Developer Decisions &amp; Outstanding Gates</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-2 text-xs">
            {morningReport.outstanding.map((item, idx) => (
              <li
                key={idx}
                className="flex items-start gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/50 p-2.5 text-[var(--text-primary)]"
              >
                <span className="font-mono text-[var(--text-muted)]">{idx + 1}.</span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {/* Quality-Gate & Verification Matrix */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Quality-Gate &amp; Verification Status</CardTitle>
            <CardDescription>Required checks and SonarQube separation</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
              <div className="font-semibold">SonarQube Evidence</div>
              <div className="text-[var(--text-secondary)]">
                Target:{" "}
                <span className="font-mono">
                  {morningReport.sonar.target ? morningReport.sonar.target.status : "unavailable"}
                </span>{" "}
                · Candidate: <span className="font-mono">{morningReport.sonar.candidate}</span>
              </div>
            </div>
            {morningReport.refactoring.requiredVerification.map((check) => (
              <div
                key={check.check}
                className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] px-3 py-2"
              >
                <span className="font-mono">{check.check}</span>
                <Badge variant={check.status === "not_run" ? "secondary" : "info"}>{check.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Work Completed &amp; Recovery Events</CardTitle>
            <CardDescription>Model requests, blocked operations, and checkpoints</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] px-3 py-2">
              <span>Model Requests Recorded</span>
              <span className="font-mono font-semibold">{morningReport.modelRequests.length}</span>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] px-3 py-2">
              <span>Rejected / Deferred Suggestions</span>
              <span className="font-mono font-semibold">
                {morningReport.rejectedSuggestions.length} / {morningReport.deferredSuggestions.length}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] px-3 py-2">
              <span>Checkpoint Recovery Events</span>
              <span className="font-mono font-semibold">{recoveryEvents.length}</span>
            </div>
            <div className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] px-3 py-2">
              <span>Workflow Failure</span>
              <span className="font-mono text-red-500">{morningReport.failure ?? "None"}</span>
            </div>
            <div className="flex items-center gap-2 text-[var(--text-muted)] pt-1">
              <FileCheck2 className="h-3.5 w-3.5" />
              <span>Developer approval: {morningReport.refactoring.developerApproval}</span>
            </div>
          </CardContent>
        </Card>
      </div>
      </>}
    </div>
  );
}
