import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { auditHandoff, guardianHandoff, strategyHandoff, type Projection } from "../src/orchestration/contracts.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";
import { commit, fixtureConfig, modelFixture, scanFixture } from "./fixtures/workflow-fixture.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "archpilot-workflow-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function run(request = modelFixture(), scan = scanFixture(), requestBudget = 8, model?: string) {
  const service = new ArchitectureWorkflows(fixtureConfig(root, requestBudget, model), { request, scan });
  try {
    const { jobId } = service.start("shop", commit, true);
    await service.wait();
    return { status: service.status(jobId), handoffs: await service.handoffs(jobId), report: await service.report(jobId) };
  } finally { await service.close(); }
}

it("runs three native Omega agent nodes, validates handoffs and exports only the bounded evidence projection", async () => {
  const request = vi.fn(modelFixture({ rejectFirst: true }));
  const scan = vi.fn(scanFixture());
  const result = await run(request, scan);
  assert.equal(result.status.status, "succeeded");
  assert.equal(result.status.executions, 1);
  assert.deepEqual(result.status.completedSteps, ["input", "scan", "auditor", "strategist", "guardian", "final"]);
  assert.equal(scan.mock.calls.length, 1);
  assert.equal(request.mock.calls.length, 4);
  assert.deepEqual(result.status.modelRequests.map(attempt => [attempt.node, attempt.httpStatus]), [
    ["auditor", 200], ["auditor", 200], ["strategist", 200], ["guardian", 200]
  ]);
  assert.ok(result.status.activity.some(event => event.event === "auditor.tool_verified" && event.toolId === "test-evidence-receipt"));
  assert.deepEqual(Object.keys(result.handoffs.memoryIds), ["auditor", "strategist", "guardian"]);
  assert.equal(result.report.commit, commit);
  assert.equal(result.report.evidenceStatus, "complete");
  assert.ok(result.report.confirmedViolations.some(finding => finding.ruleId === "AP002" && finding.path === "lib/presentation/private_filename_canary.dart"));
  assert.deepEqual(result.report.rejectedSuggestions.map(item => item.codeValidation), ["not_run"]);
  assert.deepEqual(result.report.prioritizedRecommendations.map(item => item.codeValidation), ["not_run"]);
  const [task] = result.report.tirionTasks;
  assert.equal(task.status, "blocked_worker_isolation");
  assert.equal(task.validation, "not_run");
  assert.equal(task.baseCommit, commit);
  assert.equal(task.permittedScope.workerExecution, false);
  assert.equal(task.permittedScope.repositoryWrites, false);
  expect(result.status.taskIds).toEqual(result.report.tirionTasks.map(task => task.id));
  const wire = request.mock.calls.map(([, init]) => init?.body).join(" ");
  expect(wire).not.toMatch(/private.{0,12}canary|lib\/presentation|fixture-key|example\/|a{40}/);
  expect(wire).toMatch(/AP00[12]/);
  expect(await readFile(join(root, "events.jsonl"), "utf8")).not.toMatch(/fixture-key|private|do-not-store/);
}, 15_000); // Hosted Windows exceeded 5s for the retry and three durable agent handoffs.

it("does not trust malformed strategist output and never starts the Guardian for it", async () => {
  const result = await run(modelFixture({ malformed: true }));
  expect(result.status).toMatchObject({ status: "failed", failure: "INVALID_HANDOFF" });
  expect(result.status.modelRequests.map(attempt => attempt.node)).toEqual(["auditor", "auditor", "strategist"]);
  expect(Object.keys(result.handoffs.handoffs)).toEqual(["auditor"]);
  expect(JSON.stringify(result)).not.toContain("do-not-store-vendor");
  expect(result.report.tirionTasks).toEqual([]);
});

it("records only the rejected receipt condition for an otherwise valid Gemini Auditor handoff", async () => {
  const result = await run(modelFixture({ auditorReceiptId: "receipt.with.unsupported.punctuation" }), scanFixture(), 8,
    "google:gemini-3.5-flash-lite");
  expect(result.status).toMatchObject({ status: "failed", failure: "INVALID_HANDOFF", completedSteps: ["input", "scan"] });
  expect(result.status.activity).toContainEqual(expect.objectContaining({ node: "auditor", event: "handoff.invalid.receipt_id" }));
  expect(result.handoffs.handoffs).toEqual({});
  expect(JSON.stringify(result)).not.toContain("receipt.with.unsupported.punctuation");
  expect(await readFile(join(root, "events.jsonl"), "utf8")).not.toContain("receipt.with.unsupported.punctuation");
});

it("rejects a claimed Auditor handoff without a real Omega tool receipt", async () => {
  const result = await run(modelFixture({ noTool: true }));
  expect(result.status).toMatchObject({ status: "failed", failure: "NO_TOOL_RECEIPT" });
  expect(result.handoffs.handoffs).toEqual({});
});

it("records a transient retry, respects the persistent HTTP budget, and never claims success on partial completion", async () => {
  let attempts = 0;
  const result = await run(modelFixture({ before: () => ++attempts === 1 ? new Response("do-not-store-upstream", { status: 503 }) : undefined }), scanFixture(), 4);
  expect(result.status).toMatchObject({ status: "failed", failure: "MODEL_BUDGET" });
  expect(result.status.modelRequests.map(attempt => attempt.httpStatus)).toEqual([503, 200, 200, 200]);
  expect(result.status.activity).toContainEqual(expect.objectContaining({ event: "workflow.step.retrying", code: "PROVIDER_UPSTREAM" }));
  expect(result.report.tirionTasks).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("do-not-store-upstream");
});

it("retrieves evidence again when Omega retries the Auditor after Gemini fails on the handoff request", async () => {
  const tools: string[] = [];
  const result = await run(modelFixture({ before: (_agent, body) => {
    tools.push(body.tool_choice.function.name);
    if (tools.length === 2) return new Response(null, { status: 503 });
  } }), scanFixture(), 8, "google:gemini-3.5-flash-lite");
  expect(tools).toEqual(["retrieve_architecture_findings", "submit_architecture_audit", "retrieve_architecture_findings",
    "submit_architecture_audit", "submit_refactoring_strategy", "submit_verification_review"]);
  expect(result.status.status).toBe("succeeded");
  expect(result.status.modelRequests.map(({ httpStatus }) => httpStatus)).toEqual([200, 503, 200, 200, 200, 200]);
  expect(result.status.activity).toContainEqual(expect.objectContaining({ node: "auditor", event: "workflow.step.retrying", code: "PROVIDER_UPSTREAM" }));
  expect(result.status.activity.filter(({ event }) => event === "auditor.tool_verified")).toHaveLength(1);
  expect(Object.keys(result.handoffs.handoffs)).toEqual(["auditor", "strategist", "guardian"]);
}, 15_000);

it("stops on Gemini quota errors without automatic reattempts and stores only normalized failure data", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("do-not-store-quota", { status: 429 }));
  const result = await run(request);
  expect(request).toHaveBeenCalledOnce();
  expect(result.status).toMatchObject({ status: "failed", failure: "PROVIDER_QUOTA",
    modelRequests: [{ code: "PROVIDER_QUOTA", httpStatus: 429 }] });
  expect(JSON.stringify(result)).not.toContain("do-not-store-quota");
});

it("remains incomplete and defers proposed readiness even when a model overlooks the missing evidence", async () => {
  const result = await run(modelFixture(), scanFixture(true));
  expect(result.status.status).toBe("incomplete");
  expect(result.report.evidenceGaps).toContain("INVENTORY_WARNINGS");
  expect(result.handoffs.handoffs.guardian?.reviews.every(review => review.decision === "defer")).toBe(true);
  expect(result.report.tirionTasks).toEqual([]);
});

it("validates approvals and local access and deduplicates job starts through Fastify", async () => {
  const scan = vi.fn(scanFixture());
  const request = vi.fn(modelFixture());
  const app = buildApp(fixtureConfig(root), { geminiCheck: vi.fn().mockRejectedValue(new Error("not part of workflow")), workflow: { request, scan } });
  const headers = { host: "127.0.0.1" };
  const body = { repository: "shop", commit, approveModelEvidence: true };
  const post = (payload: object, extras = {}) => app.inject({ method: "POST", url: "/architecture-workflows", headers: { ...headers, ...extras }, payload });
  try {
    expect((await post({ ...body, source: "unrestricted" })).statusCode).toBe(400);
    expect((await post({ ...body, approveModelEvidence: "true" })).statusCode).toBe(400);
    expect((await post({ ...body, commit: "main" })).statusCode).toBe(400);
    expect((await post({ ...body, approveModelEvidence: false })).json().error.code).toBe("MODEL_EVIDENCE_NOT_APPROVED");
    expect((await post({ ...body, approveSyntheticRefactoring: "true" })).statusCode).toBe(400);
    expect((await post({ ...body, approveSyntheticRefactoring: true })).json().error.code).toBe("SYNTHETIC_REFACTORING_NOT_APPROVED");
    expect((await post(body, { origin: "http://127.0.0.1" })).statusCode).toBe(403);
    const [first, duplicate] = await Promise.all([post(body), post(body)]);
    expect(first.statusCode).toBe(202);
    expect(duplicate.json().jobId).toBe(first.json().jobId);
    const url = first.headers.location!;
    await vi.waitFor(async () => expect((await app.inject({ url, headers })).json().status).toBe("succeeded"), { timeout: 6000 });
    expect((await post(body)).statusCode).toBe(200);
    expect((await app.inject({ url: `${url}/handoffs`, headers })).json().handoffs.guardian.reviews).toHaveLength(2);
    expect((await app.inject({ url: `${url}/report`, headers })).json().tirionTasks).toHaveLength(2);
    expect((await app.inject({ url: "/architecture-workflows/nope", headers })).statusCode).toBe(400);
    expect(scan).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(4);
  } finally { await app.close(); }
}, 15_000);

it("restarts a fresh process after a committed Auditor checkpoint and resumes only unfinished agent work", async () => {
  const launch = (...args: string[]) => promisify(execFile)(process.execPath,
    ["--import", "tsx", resolve("tests/fixtures/workflow-restart-child.ts"), root, ...args], { timeout: 50_000 });
  const interrupted = await launch("interrupt").catch((error: unknown) => error);
  expect(interrupted).toMatchObject({ code: 73, stdout: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const resumed = JSON.parse((await launch("resume", (interrupted as { stdout: string }).stdout)).stdout);
  expect(resumed).toMatchObject({ status: "succeeded", executions: 2, starts: ["input", "scan", "auditor", "strategist", "guardian", "final"],
    requests: ["auditor", "auditor", "strategist", "guardian"], scanCallsInResume: 0, modelCallsInResume: 2 });
}, 110_000);

it("rejects invented IDs, repeated choices and review coverage gaps in structured handoffs", () => {
  const evidence: Projection = { incomplete: false, totalFindings: 1, facts: [{ id: "F1", ruleId: "AP003", severity: "high",
    category: "confirmed", confidence: 1, relationships: 2, conditional: false, impact: "File cycle" }] };
  expect(() => auditHandoff({ focus: ["F2"] }, evidence)).toThrow("INVALID_HANDOFF");
  const audit = auditHandoff({ focus: ["F1"] }, evidence);
  const proposal = { id: "F1", action: "extract_contract", alternative: "extract_contract", impact: "high", risk: "medium",
    feasibility: "high", tradeoff: "less_coupling" };
  expect(() => strategyHandoff({ plans: [proposal] }, evidence, audit)).toThrow("INVALID_HANDOFF");
  const strategy = strategyHandoff({ plans: [{ ...proposal, alternative: "reverse_dependency" }] }, evidence, audit);
  expect(() => guardianHandoff({ reviews: [] }, evidence, strategy)).toThrow("INVALID_HANDOFF");
});
