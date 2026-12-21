import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { loadConfig } from "../src/config.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";

function gitPath() {
  const git = process.platform === "win32" ? "git.exe" : "git";
  return process.env.ARCHPILOT_REPOSITORY_GIT_EXECUTABLE ?? realpathSync((process.env.PATH ?? "").split(delimiter)
    .filter(path => path.length > 0).map(path => join(path, git)).find(path => existsSync(path)) ?? git);
}
const receiptDigest = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 16);

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== "--approve-synthetic-gemini") {
    console.error("Pass --approve-synthetic-gemini to submit only sanitized synthetic fixture evidence to Gemini.");
    process.exitCode = 1;
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    console.error("Set GEMINI_API_KEY in the runtime environment or ignored .env. No request was made.");
    process.exitCode = 1;
    return;
  }
  const executable = gitPath();
  const temporary = await mkdtemp(join(tmpdir(), "archpilot-omega-live-"));
  try {
    const git = (...args: string[]) => execFileSync(executable,
      ["-c", "core.hooksPath=./absent-hooks", "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", ...args], {
        cwd: temporary, encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "pipe"],
        env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: join(temporary, "absent-global-config"), GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" }
      }).trim();
    const fixture = resolve("tests/fixtures/flutter_shop");
    await cp(join(fixture, "pubspec.yaml"), join(temporary, "pubspec.yaml"));
    await cp(join(fixture, "lib"), join(temporary, "lib"), { recursive: true });
    await cp(join(fixture, "step6", "lib"), join(temporary, "lib"), { recursive: true });
    git("init", "--quiet", "--template=", "--initial-branch=main");
    git("add", "--all");
    git("commit", "--quiet", "-m", "Synthetic architecture workflow fixture");
    const commit = git("rev-parse", "HEAD");
    const config = loadConfig({ GEMINI_API_KEY: process.env.GEMINI_API_KEY, OMEGA_MODEL: "google:gemini-3.5-flash-lite",
      ARCHPILOT_REPOSITORY_GIT_EXECUTABLE: executable, ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ fixture: { kind: "local", path: temporary } }),
      ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES: "fixture", ARCHPILOT_WORKFLOW_RUNS_DIR: process.env.ARCHPILOT_WORKFLOW_RUNS_DIR,
      ARCHPILOT_WORKFLOW_MODEL_REQUESTS: process.env.ARCHPILOT_WORKFLOW_MODEL_REQUESTS,
      ARCHPILOT_WORKFLOW_TIMEOUT_SECONDS: process.env.ARCHPILOT_WORKFLOW_TIMEOUT_SECONDS,
      ARCHPILOT_ARCHITECTURE_POLICIES: JSON.stringify({ fixture: {
        thresholds: { fanOut: 4, classLines: 16, functionLines: 8, widgetLines: 12, duplicateTokens: 20,
          businessBranches: 2, widgetConstructors: 4, widgetBranches: 2 },
        classification: [{ path: "lib/main.dart", layer: "core", role: "composition" }, { path: "lib/catalog.dart", layer: "domain" }],
        featureAllowances: [{ from: "lib/features/cart", to: "lib/features/catalog/domain/product.dart", reason: "Approved fixture value type" }]
      } }) });
    const service = new ArchitectureWorkflows(config);
    try {
      const { jobId } = service.start("fixture", commit, true);
      await service.wait();
      const status = service.status(jobId);
      const report = await service.report(jobId);
      const handoffs = await service.handoffs(jobId);
      const summary = { fixtureCommit: commit, at: status.endedAt, model: status.model, status: status.status, failure: status.failure,
        omegaWorkflowReceipt: status.workflowTraceId ? receiptDigest(status.workflowTraceId) : undefined,
        completedSteps: status.completedSteps,
        agentReceipts: status.activity.flatMap(event => event.event === "workflow.step.finished" &&
          ["auditor", "strategist", "guardian"].includes(event.node ?? "") && event.traceId ?
          [{ agent: event.node, traceDigest: receiptDigest(event.traceId) }] : []),
        toolReceipts: status.activity.flatMap(event => event.toolId ? [{ event: event.event, receiptDigest: receiptDigest(event.toolId) }] : []),
        modelRequests: status.modelRequests.map(({ node, httpStatus, code }) => ({ node, httpStatus, code })),
        validatedHandoffs: Object.keys(handoffs.memoryIds), confirmed: report.confirmedViolations.length, advisories: report.advisories.length,
        handoffDiagnostics: status.activity.filter(event => event.event.startsWith("handoff.invalid.")).map(event => ({ stage: event.node, issue: event.event })),
        reviewReady: report.prioritizedRecommendations.length, rejected: report.rejectedSuggestions.length, deferred: report.deferredSuggestions.length,
        blockedTirionTasks: report.tirionTasks.length, codeValidation: "not_run" };
      console.log(JSON.stringify(summary, null, 2));
      if (status.status !== "succeeded" || summary.agentReceipts.length !== 3 || summary.toolReceipts.length !== 5) process.exitCode = 1;
    } finally { await service.close(); }
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

await main().catch(() => {
  console.error("Synthetic workflow did not produce a safe terminal receipt; check the private run store and operator setup.");
  process.exitCode = 1;
});
