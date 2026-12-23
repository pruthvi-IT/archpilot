import { useConsole } from "../context/ConsoleContext";
import type { ShiftSnapshot } from "../types/archpilot";
import { isTerminalWorkflow } from "../workflowPresentation";
import { Badge } from "./ui/badge";

export function ShiftOutcomes({ snapshots }: { snapshots: ShiftSnapshot[] }) {
  const { shiftReport, shiftJobReports, morningReport } = useConsole();
  if (!snapshots.length) return <p>No shift snapshots have been recorded yet.</p>;

  return <ul className="divide-y divide-[var(--border-subtle)] rounded-md border border-[var(--border-subtle)]">
    {snapshots.map(snapshot => {
      const { alias, commit, jobId, status, failure } = snapshot;
      const report = jobId && morningReport?.jobId === jobId && morningReport.repository === alias && morningReport.commit === commit
        ? morningReport : jobId ? shiftJobReports.get(jobId) : null;
      return <li key={jobId ?? `${alias}:${commit}`} className="space-y-1 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono"><strong>{alias}</strong> @{commit.slice(0, 10)}</span>
          <Badge variant={status === "succeeded" ? "success" : status === "incomplete" ? "warning" : "outline"}>{status}</Badge>
        </div>
        {failure && <p>{failure}</p>}
        {report ? <>
          <p>{report.confirmedViolations.length + report.advisories.length} findings ({report.confirmedViolations.length} confirmed · {report.advisories.length} advisories) · {report.prioritizedRecommendations.length} review-ready plans · {report.modelRequests.length} model requests</p>
          {(report.confirmedViolations.length > 0 || report.advisories.length > 0) && <details>
            <summary className="cursor-pointer">Available findings for {alias}</summary>
            <ul className="max-h-48 space-y-1 overflow-y-auto pl-4 pt-1">
              {[...report.confirmedViolations, ...report.advisories].map((finding, index) => <li key={index}>
                {typeof finding.ruleId === "string" ? finding.ruleId : "Finding"}
                {typeof finding.category === "string" && ` · ${finding.category}`}
                {typeof finding.path === "string" && <> · <code className="break-all">{finding.path}</code></>}
              </li>)}
            </ul>
          </details>}
        </> : jobId && shiftReport && isTerminalWorkflow(status) && <p>
          {report === undefined ? "Loading saved findings…" : "Saved findings unavailable."}
        </p>}
      </li>;
    })}
  </ul>;
}
