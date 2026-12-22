import { AlertTriangle, Clock, ShieldCheck, Terminal } from "lucide-react";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { useConsole } from "../context/ConsoleContext";

export function NightShiftPage() {
  const { shiftStatus } = useConsole();

  const completedSnapshots = shiftStatus.snapshots.filter((s) =>
    ["succeeded", "incomplete", "failed"].includes(s.status)
  );
  const pendingSnapshots = shiftStatus.snapshots.filter(
    (s) => !["succeeded", "incomplete", "failed"].includes(s.status)
  );
  const recoveryEvents = shiftStatus.events.filter((e) => e.kind === "shift.resumed");

  return (
    <div className="space-y-6">
      {/* Honest Read-Only Monitoring Notice */}
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardContent className="flex items-start gap-3 py-4 text-xs">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold text-[var(--text-primary)]">
              Read-Only Shift Monitor · No Uncontrolled Dispatch
            </div>
            <div className="text-[var(--text-secondary)]">
              The 6-hour autonomous night shift is controlled via the local CLI (
              <code className="font-mono">scripts/shift.ts</code>) with explicit{" "}
              <code className="font-mono">--approve-read-only-shift</code> authorization. No HTTP control endpoint is exposed by the backend, so this panel provides honest read-only monitoring.
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardDescription>Shift State</CardDescription>
              <ProvenanceBadge provenance={shiftStatus.provenance} />
            </div>
            <CardTitle className="text-xl capitalize">{shiftStatus.state}</CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)]">
            Operating Mode: <span className="font-mono">{shiftStatus.mode}</span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Shift Duration</CardDescription>
            <CardTitle className="text-xl font-mono">
              {shiftStatus.elapsedMs !== undefined
                ? `${Math.round(shiftStatus.elapsedMs / 60_000)}m / ${shiftStatus.plannedDurationHours}h`
                : "Not recorded"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)] flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5" />
            <span>{shiftStatus.startedAt ? `Started ${new Date(shiftStatus.startedAt).toLocaleString()}` : "Not started"}</span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Tasks (Completed / Pending)</CardDescription>
            <CardTitle className="text-xl font-mono">
              {completedSnapshots.length} / {pendingSnapshots.length}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)]">
            Total Snapshots: {shiftStatus.snapshots.length}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Model Request Budget</CardDescription>
            <CardTitle className="text-xl font-mono">
              {shiftStatus.modelRequestsUsed !== undefined && shiftStatus.modelRequestCeiling !== undefined
                ? `${shiftStatus.modelRequestsUsed} / ${shiftStatus.modelRequestCeiling}`
                : "Unavailable"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-3 text-xs text-[var(--text-secondary)] flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Tirion: {shiftStatus.tirion}</span>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Shift Timestamps &amp; Recovery Events</CardTitle>
            <CardDescription>Start/end bounds and durable resume events</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2 rounded-md border border-[var(--border-subtle)] p-3">
              <div>
                <span className="text-[var(--text-muted)]">Started At:</span>{" "}
                <span className="font-mono">{shiftStatus.startedAt ?? "Pending"}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)]">Planned End:</span>{" "}
                <span className="font-mono">{shiftStatus.plannedEndAt ?? "Pending"}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)]">Ended At:</span>{" "}
                <span className="font-mono">{shiftStatus.endedAt ?? "—"}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)]">Recovery Events:</span>{" "}
                <span className="font-mono">{recoveryEvents.length}</span>
              </div>
            </div>
            {shiftStatus.note && (
              <div className="flex items-start gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] p-3 text-[var(--text-secondary)]">
                <Terminal className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{shiftStatus.note}</span>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Shift Job Activity</CardTitle>
            <CardDescription>Snapshots queued and processed during the shift</CardDescription>
          </CardHeader>
          <CardContent className="text-xs">
            {shiftStatus.snapshots.length === 0 ? (
              <div className="py-8 text-center text-[var(--text-muted)]">
                No shift snapshots have been recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] rounded-md border border-[var(--border-subtle)]">
                {shiftStatus.snapshots.map((snap, idx) => (
                  <div key={idx} className="flex items-center justify-between px-3 py-2">
                    <div>
                      <span className="font-mono font-semibold">{snap.alias}</span>{" "}
                      <span className="font-mono text-[var(--text-muted)]">@{snap.commit.slice(0, 10)}</span>
                    </div>
                    <Badge variant="outline">{snap.status}</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
