import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createSyntheticFixture, domain, nativeGit, presentation } from "../scripts/synthetic-refactoring-fixture.js";
import { buildApp } from "../src/app.js";
import { defaultPolicy } from "../src/architecture/policy.js";
import { scanArchitecture } from "../src/architecture/service.js";
import { loadConfig } from "../src/config.js";
import { snapshotEvidence, type Strategy } from "../src/orchestration/contracts.js";
import { ProposalError, sourceDigest, validateAlternative, type RefactoringTask } from "../src/orchestration/refactoring-contract.js";
import { syntheticRefactoring } from "../src/orchestration/refactoring.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";
import { runTirionProposal, WorkerError, type WorkerRunner } from "../src/tirion.js";
import { modelFixture } from "./fixtures/workflow-fixture.js";

let fixture: Awaited<ReturnType<typeof createSyntheticFixture>>;
let runs: string;
const tirion = { workerHome: undefined, executable: process.execPath, timeoutSeconds: 5 };
const source = () => ({ kind: "local", path: fixture.root } as const);
const adapter = (worker: typeof runTirionProposal) => syntheticRefactoring({ ...fixture, tirion }, worker);
const receipt = { transport: "native_cli", digest: "mock-receipt", modelSteps: 1, repositoryAccess: "none" } as const;
const parseTask = (input: string) => JSON.parse(input.slice(input.indexOf("\n") + 1)) as RefactoringTask;
const edit = { path: presentation, before: "import '../data/quote_repository.dart';\n\nint badgePrice(int cents) => QuoteRepository().quote(cents);",
  after: "import '../domain/quote_price.dart';\n\nint badgePrice(int cents) => quotePrice(cents);" };
const alternative = (patch = edit) => ({ rationale: "Use the existing domain function.", risk: "low", requiredChecks: ["package_tests"], edits: [patch] });
const output = (task: RefactoringTask, alternatives: unknown[] = [alternative()]) => ({ findingId: task.finding.fingerprint,
  baseCommit: task.baseCommit, recommendation: "compare", rationale: "Compare the migration options.", alternatives });
const approved = () => loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", GEMINI_API_KEY: "fixture-key", OMEGA_MODEL: "google:gemini-fixture",
  ARCHPILOT_REPOSITORY_GIT_EXECUTABLE: fixture.git, ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ shop: source() }),
  ARCHPILOT_WORKFLOW_RUNS_DIR: runs, ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES: "shop" });

beforeAll(async () => { fixture = await createSyntheticFixture(nativeGit()); }, 20_000);
afterAll(async () => { await fixture?.cleanup(); });
beforeEach(async () => { runs = await mkdtemp(join(tmpdir(), "archpilot-refactoring-tests-")); });
afterEach(async () => { await rm(runs, { recursive: true, force: true }); });

async function evaluate(worker: typeof runTirionProposal, rule: "AP001" | "AP006" | "AP102" = "AP001") {
  const signal = AbortSignal.timeout(15_000);
  const evidence = snapshotEvidence(await scanArchitecture("shop", source(), fixture.commit, { gitExecutable: fixture.git, signal }));
  const fact = evidence.projection.facts.find(item => item.ruleId === rule)!;
  const strategy: Strategy = { plans: [{ id: fact.id, action: rule === "AP102" ? "review_business_logic" : "depend_on_contract",
    alternative: rule === "AP102" ? "keep_ui_logic" : "move_wiring", impact: "high", risk: "low",
    feasibility: "high", tradeoff: "smallest_scope", priority: 1 }] };
  return adapter(worker).evaluate(evidence, strategy, defaultPolicy, signal);
}

it("evaluates isolated alternatives against the pinned fixture and rejects new confirmed findings", async () => {
  const original = await readFile(join(fixture.root, presentation), "utf8");
  const worker: typeof runTirionProposal = async (_, { input }) => ({ receipt, output: output(parseTask(input), [
    alternative({ ...edit, path: domain, before: "int quotePrice(int cents) => cents + 25;",
      after: "import '../data/quote_repository.dart';\nint quotePrice(int cents) => QuoteRepository().quote(cents);" }), alternative()
  ]) });
  const result = await evaluate(worker);
  expect(result).toMatchObject({ status: "pending_verification", before: { status: "complete" }, selected: "alternative-2",
    alternatives: [{ status: "rejected", reason: "ARCHITECTURE_REGRESSION" }, { status: "architecture_passed", after: { confirmed: 0 } }],
    verification: "not_run" });
  expect(result.alternatives?.[1]?.findingsAddressed).toContain(result.findingId);
  expect(await readFile(join(fixture.root, presentation), "utf8")).toBe(original);
  expect(JSON.stringify(result)).not.toContain("sourceEvidence");
}, 20_000);

it("keeps a finding's identity when the overlay only moves its source lines", async () => {
  const worker: typeof runTirionProposal = async (_, { input }) => ({ receipt, output: output(parseTask(input), [
    alternative({ ...edit, after: `// Candidate explanation.\n${edit.before}` })
  ]) });
  await expect(evaluate(worker)).resolves.toMatchObject({ status: "rejected", selected: undefined,
    alternatives: [{ status: "rejected", reason: "NO_TARGET_IMPROVEMENT", findingsAddressed: [], newConfirmed: [] }] });
}, 20_000);

it("compares two architecture-passing candidates deterministically and honors no change", async () => {
  const worker = (noChange: boolean): typeof runTirionProposal => async (_, { input }) => {
    const task = parseTask(input);
    return { receipt, output: { ...output(task, [alternative({ ...edit, after: edit.after + "\n\n// Extra explanation.\n" }), alternative()]),
      recommendation: noChange ? "no_change" : "compare" } };
  };
  expect(await evaluate(worker(false))).toMatchObject({ status: "pending_verification", selected: "alternative-2" });
  expect(await evaluate(worker(true))).toMatchObject({ status: "no_change", selected: undefined });
}, 20_000);

it("supports concrete repository leakage and lets a presentation advisory recommend no change", async () => {
  await expect(evaluate(async (_, { input }) => ({ receipt, output: output(parseTask(input)) }), "AP006"))
    .resolves.toMatchObject({ status: "pending_verification", task: { finding: { ruleId: "AP006" } } });
  await expect(evaluate(async (_, { input }) => ({ receipt, output: { ...output(parseTask(input), []), recommendation: "no_change" } }), "AP102"))
    .resolves.toMatchObject({ status: "no_change", task: { finding: { ruleId: "AP102", category: "advisory" },
      requiredChecks: expect.arrayContaining(["widget_behavior"]) } });
}, 20_000);

it("normalizes worker failure and malformed results without logging private bodies", async () => {
  await expect(evaluate(async () => { throw new WorkerError("AUTH_UNAVAILABLE"); })).resolves.toMatchObject({
    status: "worker_failed", failure: "AUTH_UNAVAILABLE" });
  const rejected = await evaluate(async (_, { input }) => ({ receipt, output: { ...output(parseTask(input)), bogus: "private-canary" } }));
  expect(rejected).toMatchObject({ status: "rejected", failure: "MALFORMED_OUTPUT" });
  expect(JSON.stringify(rejected)).not.toContain("private-canary");
}, 20_000);

it.each([
  [{ path: "lib/../quote_badge.dart" }, "UNAUTHORIZED_PATH"], [{ path: "lib/PRESENTATION/quote_badge.dart" }, "UNAUTHORIZED_PATH"],
  [{ path: "lib/credentials.dart" }, "UNAUTHORIZED_PATH"], [{ after: "final apiKey = 'private';" }, "CREDENTIAL_CHANGE"],
  [{ after: "dart\x00" }, "NON_TEXT_CHANGE"], [{ after: "x".repeat(6001) }, "EXCESSIVE_SCOPE"],
  [{ before: "does not occur" }, "AMBIGUOUS_EDIT"]
])("rejects an unsafe replacement %#", async (patch, reason) => {
  const result = await evaluate(async (_, { input }) => ({ receipt, output: output(parseTask(input), [alternative({ ...edit, ...patch })]) }));
  expect(result.alternatives).toEqual([{ id: "alternative-1", status: "rejected", reason }]);
});

it("rejects stale commit and stale file preimages", async () => {
  await expect(evaluate(async (_, { input }) => ({ receipt, output: { ...output(parseTask(input)), baseCommit: "0".repeat(40) } })))
    .resolves.toMatchObject({ status: "rejected", failure: "STALE_SNAPSHOT" });
  const base = edit.before;
  const task = { requiredChecks: [], permittedFiles: [presentation],
    sourceEvidence: [{ path: presentation, text: base, digest: sourceDigest(base) }] } as unknown as RefactoringTask;
  expect(() => validateAlternative(alternative(), task, new Map([[presentation, base + "\n"]]))).toThrow(ProposalError);
});

it("publishes a synthetic proposal through Fastify without sending source or candidate code to the Guardian", async () => {
  const request = vi.fn(modelFixture());
  const worker = vi.fn<typeof runTirionProposal>(async (_, { input }) => ({ receipt, output: output(parseTask(input)) }));
  const app = buildApp(approved(), { workflow: { request, refactoring: adapter(worker) } });
  const headers = { host: "127.0.0.1" };
  try {
    const queued = await app.inject({ method: "POST", url: "/architecture-workflows", headers,
      payload: { repository: "shop", commit: fixture.commit, approveModelEvidence: true, approveSyntheticRefactoring: true } });
    expect(queued.statusCode).toBe(202);
    const url = queued.headers.location!;
    await vi.waitFor(async () => {
      const status = (await app.inject({ url, headers })).json();
      expect(status.status, JSON.stringify({ failure: status.failure, steps: status.completedSteps, requests: status.modelRequests })).toBe("succeeded");
    }, { timeout: 9000 });
    expect(worker).toHaveBeenCalledOnce();
    expect((await app.inject({ url: `${url}/proposals`, headers })).json()).toMatchObject({ status: "pending_verification" });
    expect((await app.inject({ url: `${url}/report`, headers })).json().refactoring.requiredVerification)
      .toContainEqual({ check: "architecture_rescan", status: "passed_on_synthetic_candidate" });
    expect(request.mock.calls.map(([, init]) => init?.body).join(" ")).not.toMatch(/quote_badge|QuoteRepository|badgePrice|cents/);
  } finally { await app.close(); }
}, 25_000);

it("recovers a completed Tirion checkpoint without another provider dispatch", async () => {
  const worker = vi.fn<typeof runTirionProposal>(async (_, { input }) => ({ receipt, output: output(parseTask(input)) }));
  const refactoring = adapter(worker);
  const config = approved();
  let closed: Promise<void> | undefined;
  const first = new ArchitectureWorkflows(config, { request: modelFixture(), refactoring, checkpoint(job) {
    if (!closed && job.checkpoint?.completedNodeIds.includes("tirion")) closed = first.close();
  } });
  const { jobId } = first.start("shop", fixture.commit, true, true);
  await first.wait();
  if (!closed) await first.close();
  else await closed;
  const next = new ArchitectureWorkflows(config, { request: modelFixture(), refactoring });
  try {
    next.resumePending();
    await next.wait();
    expect(next.status(jobId)).toMatchObject({ status: "succeeded", executions: 2, refactoringStatus: "pending_verification" });
    expect(worker).toHaveBeenCalledOnce();
  } finally { await next.close(); }
}, 25_000);

it("does not replay an interrupted dispatch when the provider outcome is unknown", async () => {
  let closed: Promise<void> | undefined;
  const worker = vi.fn<typeof runTirionProposal>(async () => {
    closed = first.close();
    throw new Error("worker interrupted");
  });
  const refactoring = adapter(worker);
  const config = approved();
  const first = new ArchitectureWorkflows(config, { request: modelFixture(), refactoring });
  const { jobId } = first.start("shop", fixture.commit, true, true);
  await first.wait();
  if (!closed) await first.close();
  else await closed;
  const next = new ArchitectureWorkflows(config, { request: modelFixture(), refactoring });
  try {
    next.resumePending();
    await next.wait();
    expect(next.status(jobId)).toMatchObject({ status: "succeeded", executions: 2, refactoringStatus: "interrupted" });
    expect(worker).toHaveBeenCalledOnce();
  } finally { await next.close(); }
}, 25_000);

it("requires a dedicated profile and uses stdin with existing Tirion restrictions", async () => {
  const request = { input: "synthetic-source-canary", schema: "{}", signal: AbortSignal.timeout(5000) };
  const cli = vi.fn<WorkerRunner>().mockResolvedValue({ stdout: JSON.stringify({ schema_version: 1, exit_code: 0, exit_classification: "success",
    session_id: "synthetic-session-canary", model_steps: 1, structured_output: { alternatives: [] } }) });
  await expect(runTirionProposal(tirion, request, cli)).rejects.toMatchObject({ code: "AUTH_UNAVAILABLE" });
  expect(cli).not.toHaveBeenCalled();
  const result = await runTirionProposal({ ...tirion, workerHome: runs }, request, cli, { GEMINI_API_KEY: "secret-canary" });
  expect(result.receipt).toMatchObject({ digest: expect.stringMatching(/^[a-f0-9]{16}$/), repositoryAccess: "none" });
  expect(JSON.stringify(result)).not.toContain("synthetic-session-canary");
  const [, args, options] = cli.mock.calls[0];
  expect(args).toContain("--deny-tool");
  expect(args).toContain("required");
  expect(args.slice(-2)).toEqual(["--prompt", "-"]);
  expect(args.join(" ")).not.toContain("synthetic-source-canary");
  expect(options.input).toBe(request.input);
  expect(options.env.GEMINI_API_KEY).toBeUndefined();
});
