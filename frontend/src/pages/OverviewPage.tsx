import { AlertTriangle, CheckCircle2, FileCode2, GitCommitHorizontal, ShieldAlert, XCircle } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useConsole } from "../context/ConsoleContext";
import type { PageId } from "../components/Layout";

export function OverviewPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  const {
    dataMode,
    backendReachable,
    integrations,
    integrationsError,
    inventory,
    scanHealth,
    workflowStatus,
    morningReport,
    shiftStatus,
    provenance
  } = useConsole();

  const confirmedTotal = scanHealth
    ? Object.values(scanHealth.summary.confirmed).reduce((acc, n) => acc + n, 0)
    : null;
  const advisoryTotal = scanHealth
    ? Object.values(scanHealth.summary.advisory).reduce((acc, n) => acc + n, 0)
    : null;

  const severityChartData = scanHealth
    ? (["critical", "high", "medium", "low", "info"] as const).map((sev) => ({
        severity: sev,
        confirmed: scanHealth.summary.confirmed[sev],
        advisory: scanHealth.summary.advisory[sev]
      }))
    : [];

  const sonarTarget = morningReport?.sonar.target ?? null;
  const scanBaseline = inventory?.sonarBaseline;

  return (
    <div className="space-y-6">
      {dataMode === "live" && backendReachable === false && (
        <Card className="border-red-500/40 bg-red-500/5">
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-red-600 dark:text-red-400">
                <XCircle className="h-4 w-4" />
                <span>Local Backend Unreachable</span>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                {integrationsError ?? "Start the Fastify backend on 127.0.0.1:3000 (npm run backend) or switch to Preview Fixture mode."}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => onNavigate("scanner")}>
              Open Scanner
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Top KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription>Approved Repository &amp; Commit</CardDescription>
              <ProvenanceBadge provenance={inventory ? provenance : "unavailable"} />
            </div>
            <CardTitle className="text-lg font-mono">
              {inventory ? inventory.repository.alias : "Unavailable"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)] space-y-1">
            <div className="flex items-center gap-1.5 font-mono">
              <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate">{inventory ? inventory.repository.commit.slice(0, 12) : "No scan loaded"}</span>
            </div>
            <div>{inventory ? `Kind: ${inventory.repository.kind}` : "Run a scan in Repository Scanner."}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription>Architecture Health Score</CardDescription>
              <ProvenanceBadge provenance={scanHealth ? provenance : "unavailable"} />
            </div>
            <CardTitle className="text-2xl font-bold tabular-nums">
              {scanHealth && scanHealth.score !== null ? `${scanHealth.score} / 100` : "Unavailable"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)] flex items-center justify-between">
            <span>Scan Completeness</span>
            {scanHealth ? (
              <Badge variant={scanHealth.status === "complete" ? "success" : "warning"}>
                {scanHealth.status}
              </Badge>
            ) : (
              <Badge variant="secondary">unavailable</Badge>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription>Findings Summary</CardDescription>
              <ProvenanceBadge provenance={scanHealth ? provenance : "unavailable"} />
            </div>
            <CardTitle className="text-2xl font-bold tabular-nums">
              {confirmedTotal !== null ? `${confirmedTotal} confirmed` : "Unavailable"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)] flex items-center justify-between">
            <span>Advisory Findings</span>
            <span className="font-mono font-semibold text-[var(--text-primary)]">
              {advisoryTotal !== null ? advisoryTotal : "—"}
            </span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription>Analyzed Files</CardDescription>
              <ProvenanceBadge provenance={scanHealth ? provenance : "unavailable"} />
            </div>
            <CardTitle className="text-2xl font-bold tabular-nums flex items-center gap-2">
              <FileCode2 aria-hidden="true" className="h-5 w-5 text-[var(--text-muted)]" />
              <span>{scanHealth ? scanHealth.coverage.analyzedFiles : "Unavailable"}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)] flex items-center justify-between">
            <span>Unclassified Files</span>
            <span className="font-mono">
              {scanHealth ? scanHealth.coverage.unclassifiedFiles : "—"}
            </span>
          </CardContent>
        </Card>
      </div>

      {/* Middle Row: Severity Chart & Integrations */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Confirmed Violations &amp; Advisories by Severity</CardTitle>
                <CardDescription>
                  Confirmed structural rule violations vs advisory hypotheses
                </CardDescription>
              </div>
              <ProvenanceBadge provenance={scanHealth ? provenance : "unavailable"} />
            </div>
          </CardHeader>
          <CardContent>
            {scanHealth ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={severityChartData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                    <XAxis dataKey="severity" tick={{ fill: "var(--text-secondary)", fontSize: 12 }} />
                    <YAxis allowDecimals={false} tick={{ fill: "var(--text-secondary)", fontSize: 12 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "var(--bg-surface-elevated)",
                        borderColor: "var(--border-strong)",
                        color: "var(--text-primary)",
                        fontSize: "12px"
                      }}
                    />
                    <Bar dataKey="confirmed" name="Confirmed" fill="#ef4444" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="advisory" name="Advisory" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-64 items-center justify-center rounded-md border border-dashed border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
                No scan loaded. Start a repository scan to visualize findings by severity.
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Integration Posture</CardTitle>
            <CardDescription>Omega, Tirion, and SonarQube status</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            <div className="flex items-start justify-between gap-2 rounded-md border border-[var(--border-subtle)] p-3">
              <div>
                <div className="font-semibold text-[var(--text-primary)]">Omega / Gemini</div>
                <div className="text-[var(--text-muted)] font-mono mt-0.5">
                  {integrations ? integrations.gemini.model : "Unavailable"}
                </div>
              </div>
              {integrations ? (
                <Badge
                  variant={
                    integrations.gemini.status === "verified"
                      ? "success"
                      : integrations.gemini.status === "checking"
                        ? "info"
                        : "warning"
                  }
                >
                  {integrations.gemini.status}
                </Badge>
              ) : (
                <Badge variant="secondary">unavailable</Badge>
              )}
            </div>

            <div className="flex items-start justify-between gap-2 rounded-md border border-[var(--border-subtle)] p-3">
              <div>
                <div className="font-semibold text-[var(--text-primary)]">Tirion Worker</div>
                <div className="text-[var(--text-muted)] mt-0.5">
                  {integrations
                    ? `Writes: ${integrations.tirion.repositoryWrites} · Isolation: ${integrations.tirion.isolation}`
                    : "Unavailable"}
                </div>
              </div>
              {integrations ? (
                <Badge variant={integrations.tirion.status === "unverified" ? "warning" : "secondary"}>
                  {integrations.tirion.status}
                </Badge>
              ) : (
                <Badge variant="secondary">unavailable</Badge>
              )}
            </div>

            <div className="flex items-start justify-between gap-2 rounded-md border border-[var(--border-subtle)] p-3">
              <div>
                <div className="font-semibold text-[var(--text-primary)]">SonarQube Target</div>
                <div className="text-[var(--text-muted)] mt-0.5">
                  {sonarTarget
                    ? sonarTarget.status === "matched"
                      ? `${sonarTarget.binding.project} (${sonarTarget.gate ?? "—"})`
                      : `Unavailable (${sonarTarget.reason ?? "not_configured"})`
                    : "Not independently analyzed"}
                </div>
              </div>
              <Badge variant={sonarTarget?.gate === "OK" ? "success" : sonarTarget?.gate === "ERROR" ? "warning" : "secondary"}>
                {sonarTarget?.status === "matched" ? sonarTarget.gate ?? "matched" : "unavailable"}
              </Badge>
            </div>
            {scanBaseline && <div className="rounded-md border p-3 space-y-1">
              <div className="font-semibold">SonarQube Scan Baseline</div>
              <div>{scanBaseline.project} · {scanBaseline.branch}</div>
              <div>Scanned revision: {scanBaseline.requestedRevision}</div>
              {scanBaseline.status === "matched" && scanBaseline.analyzedRevision === inventory?.repository.commit ? <>
                <div>Matched analyzed revision: {scanBaseline.analyzedRevision}</div>
                <div>Quality gate: {scanBaseline.gate} · Analyzed: {scanBaseline.analyzedAt}</div>
                <div>Analysis ID: {scanBaseline.analysisId}</div>
              </> : <div>Baseline unavailable ({scanBaseline.status === "unavailable" ? scanBaseline.reason : "REVISION_MISMATCH"})</div>}
              <div>Candidate not independently analyzed.</div>
            </div>}
            {integrations?.sonar?.targets.map(target => <div key={target.alias} className="rounded-md border p-3">
              <div>{target.project} · {target.branch} · <strong>{target.status}</strong></div>
              <div>{target.evidenceSource ? `Persisted workflow evidence · ${target.observedAt}` : "No persisted verification"}</div>
              {target.requestedRevision && <div>Requested revision: {target.requestedRevision.slice(0, 12)}</div>}
              {target.reason && <div>{target.reason}</div>}
            </div>)}
          </CardContent>
        </Card>
      </div>

      {/* Bottom Row: Latest Workflow & Night Shift */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Latest Omega Workflow</CardTitle>
                <CardDescription>Durable orchestration &amp; checkpoint progress</CardDescription>
              </div>
              {workflowStatus ? (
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
              ) : (
                <Badge variant="secondary">unavailable</Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {workflowStatus ? (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[var(--text-muted)]">Job ID:</span>{" "}
                    <span className="font-mono">{workflowStatus.jobId.slice(0, 12)}…</span>
                  </div>
                  <div>
                    <span className="text-[var(--text-muted)]">Model Budget:</span>{" "}
                    <span className="font-mono">
                      {workflowStatus.modelRequests.length} / {workflowStatus.requestBudget}
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--text-muted)]">Refactoring:</span>{" "}
                    <span className="font-mono">{workflowStatus.refactoringStatus}</span>
                  </div>
                  <div>
                    <span className="text-[var(--text-muted)]">Completed Steps:</span>{" "}
                    <span className="font-mono">{workflowStatus.completedSteps.length}</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {workflowStatus.completedSteps.map((step) => (
                    <Badge key={step} variant="success">
                      <CheckCircle2 className="h-3 w-3" />
                      {step}
                    </Badge>
                  ))}
                </div>
              </>
            ) : (
              <div className="text-[var(--text-muted)]">
                No workflow job loaded. Dispatch or inspect a workflow in Agent Activity.
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Night Shift Status</CardTitle>
                <CardDescription>Autonomous read-only maintenance window</CardDescription>
              </div>
              <Badge variant="warning">{shiftStatus.state}</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <span className="text-[var(--text-muted)]">Planned Duration:</span>{" "}
                <span className="font-mono">{shiftStatus.plannedDurationHours} hours</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)]">Mode:</span>{" "}
                <span className="font-mono">{shiftStatus.mode}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)]">Tirion Dispatch:</span>{" "}
                <span className="font-mono">{shiftStatus.tirion}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)]">Snapshots:</span>{" "}
                <span className="font-mono">{shiftStatus.snapshots.length}</span>
              </div>
            </div>
            {shiftStatus.note && (
              <div className="flex items-start gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-2.5 text-[var(--text-secondary)]">
                {shiftStatus.state === "pending" ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500 mt-0.5" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                )}
                <span>{shiftStatus.note}</span>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
