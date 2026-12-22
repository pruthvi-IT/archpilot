import { Download, FileCheck2, ShieldAlert } from "lucide-react";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useConsole } from "../context/ConsoleContext";

export function MorningReportPage() {
  const { shiftReport, morningReport, jobProvenance } = useConsole();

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

  const shiftSummary = shiftReport && <Card><CardHeader><CardTitle>Persisted shift morning report</CardTitle>
    <CardDescription>{shiftReport.startedAt} · {shiftReport.state}</CardDescription></CardHeader>
    <CardContent>{shiftReport.distinctFindings} distinct findings · {shiftReport.distinctReviewReadyPlans} review-ready plans · {shiftReport.modelRequestsUsed} / {shiftReport.modelRequestCeiling} model requests</CardContent></Card>;
  if (!morningReport) {
    if (shiftSummary) return shiftSummary;
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>Morning Handover Report</CardTitle>
              <CardDescription>Complete an Omega workflow or switch to Preview Fixture mode to inspect a handover report.</CardDescription>
            </div>
            <ProvenanceBadge provenance="unavailable" />
          </div>
        </CardHeader>
        <CardContent className="py-10 text-center text-xs text-[var(--text-muted)]">
          No terminal workflow morning report is currently loaded.
        </CardContent>
      </Card>
    );
  }

  const recoveryEvents = morningReport.agentActivity.filter(
    (a) => a.event === "job.resumed" || a.event === "job.interrupted" || a.event === "workflow.step.retrying"
  );

  return (
    <div className="space-y-6">
      {shiftSummary}
      {/* Header Summary */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base">{morningReport.title.trim() || "Architecture Morning Report"}</CardTitle>
              <CardDescription className="font-mono">
                {morningReport.repository} @ {morningReport.commit.slice(0, 12)} · Job {morningReport.jobId.slice(0, 12)}…
              </CardDescription>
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
    </div>
  );
}
