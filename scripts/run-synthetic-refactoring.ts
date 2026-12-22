import { createHash } from "node:crypto";
import { loadConfig } from "../src/config.js";
import { syntheticRefactoring } from "../src/orchestration/refactoring.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";
import { createSyntheticFixture, nativeGit } from "./synthetic-refactoring-fixture.js";
import { runTirionProposal, WorkerError, workerGeminiSecret } from "../src/tirion.js";

async function main() {
  const probe = process.argv[2] === "--approve-synthetic-tirion-probe";
  const serveDashboard = !probe && process.argv.length === 4 && process.argv[3] === "--serve-dashboard";
  if ((!serveDashboard && process.argv.length !== 3) || (!probe && process.argv[2] !== "--approve-synthetic-gemini-and-tirion")) {
    console.error("Pass --approve-synthetic-tirion-probe or --approve-synthetic-gemini-and-tirion [--serve-dashboard] to disclose only built-in synthetic Dart evidence.");
    process.exitCode = 1;
    return;
  }
  const operator = loadConfig();
  if (probe) {
    try {
      const result = await runTirionProposal(operator.tirion, {
        input: 'Do not use tools. Read only this synthetic Dart function: int quote(int cents) => cents + 25; Reply with the value for quote(10) as the integer field "value".',
        schema: JSON.stringify({ type: "object", properties: { value: { type: "integer" } }, required: ["value"], additionalProperties: false }),
        signal: AbortSignal.timeout((operator.tirion.timeoutSeconds + 5) * 1000)
      });
      if (result.output.value !== 35 || Object.keys(result.output).length !== 1) throw new WorkerError("INVALID_RESULT");
      console.log(JSON.stringify({ status: "verified", receipt: result.receipt }));
    } catch (error) {
      console.error(JSON.stringify({ status: "failed", code: error instanceof WorkerError ? error.code : "PROBE_FAILED" }));
      process.exitCode = 1;
    }
    return;
  }
  if (!operator.gemini.apiKey || !operator.tirion.executable || (!operator.tirion.workerHome && !process.env[workerGeminiSecret])) {
    console.error(JSON.stringify({ status: "not_dispatched", code: !operator.gemini.apiKey ? "GEMINI_NOT_CONFIGURED" :
      !operator.tirion.executable ? "NOT_CONFIGURED" : "AUTH_UNAVAILABLE" }));
    process.exitCode = 1;
    return;
  }
  const fixture = await createSyntheticFixture(nativeGit());
  try {
    const config = loadConfig({ GEMINI_API_KEY: operator.gemini.apiKey, OMEGA_MODEL: process.env.OMEGA_MODEL ?? "google:gemini-3.5-flash-lite",
      ARCHPILOT_REPOSITORY_GIT_EXECUTABLE: fixture.git, ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES: "synthetic-quote",
      ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ "synthetic-quote": { kind: "local", path: fixture.root } }),
      ARCHPILOT_WORKFLOW_RUNS_DIR: operator.workflow.root, ARCHPILOT_WORKFLOW_TIMEOUT_SECONDS: "240" });
    const refactoring = syntheticRefactoring({ ...fixture, tirion: operator.tirion });
    const service = new ArchitectureWorkflows(config, { refactoring });
    try {
      const { jobId } = service.start("synthetic-quote", fixture.commit, true, true);
      await service.wait();
      const status = service.status(jobId);
      const { proposal } = await service.proposals(jobId);
      const digest = (id?: string) => id ? createHash("sha256").update(id).digest("hex").slice(0, 16) : undefined;
      const toolCall = status.activity.find(event => event.event === "tirion.omega_tool_verified");
      console.log(JSON.stringify({ at: status.endedAt, fixtureCommit: fixture.commit, omegaStatus: status.status, omegaFailure: status.failure,
        completedSteps: status.completedSteps, omegaTraceDigest: digest(status.workflowTraceId), omegaToolDigest: digest(toolCall?.toolId),
        handoffDiagnostics: status.activity.filter(event => event.event.startsWith("handoff.invalid."))
          .map(({ node, event }) => ({ node, condition: event.slice("handoff.invalid.".length) })),
        tirionStatus: status.refactoringStatus, tirionFailure: proposal?.failure, workerDiagnostic: proposal?.workerDiagnostic,
        tirionReceipt: proposal?.receipt,
        before: proposal?.before, alternatives: proposal?.alternatives?.map(item => ({ id: item.id, status: item.status,
          reason: item.reason, after: item.after, findingsAddressed: item.findingsAddressed?.length })),
        selected: proposal?.selected, behaviorVerification: "not_run", repositoryWrites: "synthetic_overlay_only" }, null, 2));
      if (status.status !== "succeeded" || !toolCall?.toolId || !proposal?.receipt || proposal.status !== "pending_verification") process.exitCode = 1;
    } finally { await service.close(); }
    if (serveDashboard) {
      const { buildApp } = await import("../src/app.js");
      const app = buildApp({ ...config, port: operator.port, gemini: { model: config.gemini.model, apiKey: undefined },
        workflow: { ...config.workflow, aliases: new Set() } });
      try {
        const address = await app.listen({ host: config.host, port: operator.port });
        console.log(JSON.stringify({ dashboardBackend: address, repository: "synthetic-quote", mode: "read_only" }));
        await new Promise<void>(resolve => {
          const stop = () => {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            resolve();
          };
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
        });
      } finally { await app.close(); }
    }
  } finally { await fixture.cleanup(); }
}

await main().catch(() => {
  console.error(JSON.stringify({ status: "failed", code: "SYNTHETIC_WORKFLOW_FAILED" }));
  process.exitCode = 1;
});
