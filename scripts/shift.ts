import { loadConfig } from "../src/config.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";
import { ShiftRunner, shiftSettings } from "../src/orchestration/shift.js";

async function main() {
  const [, , action, approval, extra] = process.argv;
  const run = action === "start" || action === "resume";
  if (extra || (run ? approval !== "--approve-read-only-shift" : approval || !["status", "report", "public-summary"].includes(action))) {
    console.error("Usage: shift.ts start|resume --approve-read-only-shift, or shift.ts status|report|public-summary");
    process.exitCode = 1;
    return;
  }
  const config = loadConfig();
  const settings = shiftSettings(config);
  if (run && !config.gemini.apiKey) throw new Error("WORKFLOW_MODEL_NOT_CONFIGURED");
  const workflow = new ArchitectureWorkflows(config);
  let runner: ShiftRunner | undefined;
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  if (run) {
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  }
  try {
    runner = new ShiftRunner(config, settings, { workflow });
    if (run) {
      const result = await runner.run(stop.signal, action === "resume");
      console.log(JSON.stringify(result ? { mode: result.mode, state: result.state, startedAt: result.startedAt,
        endedAt: result.endedAt, elapsedMs: result.elapsedMs, snapshotCount: result.snapshots.length } : { state: "no_due_shift" }, null, 2));
    } else if (action === "status") {
      console.log(JSON.stringify(runner.status(), null, 2));
    } else {
      const report = await runner.report();
      if (!report || action === "report") console.log(JSON.stringify(report, null, 2));
      else console.log(JSON.stringify({ mode: report.mode, tirion: report.tirion, state: report.state, startedAt: report.startedAt,
        endedAt: report.endedAt, elapsedMs: report.elapsedMs, snapshots: report.snapshots.length, distinctFindings: report.distinctFindings,
        modelRequestsUsed: report.modelRequestsUsed, modelRequestCeiling: report.modelRequestCeiling,
        pollingEvents: report.events.filter(event => event.kind === "shift.poll").length,
        recoveryEvents: report.events.filter(event => event.kind === "shift.resumed").length }, null, 2));
    }
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    runner?.close();
    await workflow.close();
  }
}

await main().catch(error => {
  const code = error instanceof Error && /^(?:WORKFLOW_MODEL_NOT_CONFIGURED|SHIFT_ALREADY_RUNNING|SHIFT_APPROVAL_OR_SETTINGS_CHANGED)$/.test(error.message) ?
    error.message : "SHIFT_SETUP_OR_RUNTIME_FAILED";
  console.error(JSON.stringify({ state: "error", code }));
  process.exitCode = 1;
});
