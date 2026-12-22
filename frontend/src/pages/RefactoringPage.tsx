import { AlertTriangle, CheckCircle2, Lock, ShieldAlert, XCircle } from "lucide-react";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useConsole } from "../context/ConsoleContext";

export function RefactoringPage() {
  const { proposals, morningReport, jobProvenance } = useConsole();
  const proposal = proposals?.proposal ?? null;
  const blockedDrafts = proposals?.blockedDrafts ?? [];

  const winner = proposal?.alternatives?.find((alt) => alt.id === proposal.selected);
  const allChecksPassed = false; // Backend never authorizes candidate auto-verification without separate package/behavior/Sonar checks.

  return (
    <div className="space-y-6">
      {/* Verification Guardrail Banner */}
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold text-[var(--text-primary)]">
                Human Review Required · Automatic Merging Disabled
              </div>
              <div className="text-[var(--text-secondary)]">
                Architecture rescan passing on a synthetic candidate does not constitute full behavioural verification. Package tests, static analysis, and candidate SonarQube checks remain separate.
              </div>
            </div>
          </div>
          <Badge variant="outline">
            <Lock className="h-3 w-3" />
            No Auto-Merge
          </Badge>
        </CardContent>
      </Card>

      {/* Proposal Summary */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Target Finding &amp; Candidate Status</CardTitle>
              <CardDescription>
                {proposal ? `Finding ID: ${proposal.findingId ?? "—"}` : "No active refactoring proposal"}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <ProvenanceBadge
                provenance={
                  proposal ? jobProvenance : "unavailable"
                }
              />
              {proposal && (
                <Badge variant={proposal.status === "pending_verification" ? "warning" : "secondary"}>
                  {proposal.status}
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4 text-xs">
          {proposal ? (
            <>
              <p className="text-sm text-[var(--text-primary)]">{proposal.rationale ?? "No rationale recorded."}</p>

              {/* Before / After Metrics */}
              {proposal.before && winner?.after && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                    <div className="text-[var(--text-muted)]">Before Architecture Health</div>
                    <div className="text-xl font-bold font-mono">
                      {proposal.before.score ?? "—"} / 100
                    </div>
                    <div className="text-[var(--text-secondary)]">
                      {proposal.before.confirmed} confirmed · {proposal.before.advisories} advisories
                    </div>
                  </div>
                  <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                    <div className="text-[var(--text-muted)]">After (Selected Candidate)</div>
                    <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
                      {winner.after.score ?? "—"} / 100
                    </div>
                    <div className="text-[var(--text-secondary)]">
                      {winner.after.confirmed} confirmed · {winner.findingsAddressed?.length ?? 0} violations addressed
                    </div>
                  </div>
                  <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                    <div className="text-[var(--text-muted)]">Overall Candidate Verification</div>
                    <div className="text-base font-bold font-mono text-amber-600 dark:text-amber-400">
                      {allChecksPassed ? "verified" : "Pending Separate Checks"}
                    </div>
                    <div className="text-[var(--text-secondary)]">
                      Behavioural: {proposal.verification ?? "not_run"}
                    </div>
                  </div>
                </div>
              )}

              {/* Verification Checklist */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Tirion Receipt</div>
                  <div className="font-mono font-semibold">
                    {proposal.receipt ? `${proposal.receipt.transport} · ${proposal.receipt.modelSteps} model step(s)` : "Unavailable"}
                  </div>
                  {proposal.receipt && <div className="font-mono text-[11px] text-[var(--text-muted)]">
                    Receipt: {proposal.receipt.digest} · Repository access: {proposal.receipt.repositoryAccess}
                  </div>}
                </div>

                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Scope &amp; Preimage</div>
                  <div className="font-mono font-semibold">
                    {winner?.affectedFiles?.length ?? 0} permitted file(s)
                  </div>
                  <div className="text-[var(--text-secondary)]">Repository writes: blocked</div>
                </div>

                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Behavioural Tests</div>
                  <Badge variant="secondary">{proposal.verification ?? "not_run"}</Badge>
                  <div className="text-[var(--text-muted)]">Package tests not executed</div>
                </div>

                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Candidate SonarQube</div>
                  <Badge variant="secondary">{morningReport?.sonar.candidate ?? "not_independently_analyzed"}</Badge>
                  <div className="text-[var(--text-muted)]">Separate from ArchPilot project</div>
                </div>
              </div>
            </>
          ) : (
            <div className="py-6 text-center text-[var(--text-muted)]">
              No synthetic or live refactoring proposal available for the current job.
            </div>
          )}
        </CardContent>
      </Card>

      {/* Proposed Alternatives & Code Diffs */}
      {proposal?.alternatives && proposal.alternatives.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Proposed Alternatives &amp; Validated Code Differences</CardTitle>
            <CardDescription>Each alternative is evaluated against scope, preimage digest, and architecture rescan.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {proposal.alternatives.map((alt) => (
              <div key={alt.id} className="rounded-md border border-[var(--border-subtle)] p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold">{alt.id}</span>
                    {alt.status === "architecture_passed" ? (
                      <Badge variant="info">
                        <CheckCircle2 className="h-3 w-3" />
                        architecture_passed (unverified behavior)
                      </Badge>
                    ) : (
                      <Badge variant="danger">
                        <XCircle className="h-3 w-3" />
                        rejected ({alt.reason ?? "failed"})
                      </Badge>
                    )}
                    {proposal.selected === alt.id && <Badge variant="outline">Selected</Badge>}
                  </div>
                  {alt.findingsAddressed && alt.findingsAddressed.length > 0 && (
                    <span className="font-mono text-[var(--text-secondary)]">
                      Addressed: {alt.findingsAddressed.join(", ")}
                    </span>
                  )}
                </div>

                {alt.change && (
                  <div className="space-y-2">
                    <div className="text-[var(--text-secondary)]">{alt.change.rationale}</div>
                    {alt.change.edits.map((edit, idx) => (
                      <div key={idx} className="rounded-md border border-[var(--border-subtle)] overflow-hidden">
                        <div className="bg-[var(--bg-surface-muted)] px-3 py-1.5 font-mono text-[11px] font-medium border-b border-[var(--border-subtle)]">
                          {edit.path}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--border-subtle)] font-mono text-[11px]">
                          <pre className="p-3 bg-red-500/5 text-red-700 dark:text-red-300 overflow-x-auto whitespace-pre-wrap">
                            {edit.before}
                          </pre>
                          <pre className="p-3 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300 overflow-x-auto whitespace-pre-wrap">
                            {edit.after}
                          </pre>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Blocked Tirion Contracts */}
      <Card>
        <CardHeader>
          <CardTitle>Blocked Tirion Worker Contracts ({blockedDrafts.length})</CardTitle>
          <CardDescription>Contracts awaiting verified worker isolation and explicit human approval.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {blockedDrafts.length === 0 ? (
            <div className="text-[var(--text-muted)]">No blocked Tirion drafts recorded.</div>
          ) : (
            blockedDrafts.map((draft) => (
              <div key={draft.id} className="rounded-md border border-[var(--border-subtle)] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold">{draft.id}</span>
                  <Badge variant="warning">
                    <ShieldAlert className="h-3 w-3" />
                    {draft.status}
                  </Badge>
                </div>
                <div className="text-[var(--text-primary)]">{draft.objective}</div>
                <div className="text-[var(--text-muted)] font-mono">
                  Paths: {draft.permittedScope.candidatePaths.join(", ")} · Writes:{" "}
                  {String(draft.permittedScope.repositoryWrites)}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
