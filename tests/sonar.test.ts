import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { buildApp } from "../src/app.js";
import { ArchitectureWorkflows, sourceId } from "../src/orchestration/service.js";
import { RunStore } from "../src/orchestration/store.js";
import { ownSonarProject, readSonar, readSonarBaseline, sonarProjection, type SonarBinding, type SonarEvidence } from "../src/sonar.js";
import { commit, fixtureConfig, modelFixture, scanFixture } from "./fixtures/workflow-fixture.js";

const binding = { project: "org_target", branch: "main", scope: "target" } as const;
const token = "fixture-secret-token";
const signal = () => AbortSignal.timeout(5000);
function responses(options: { revision?: string; changed?: boolean; status?: number; missing?: boolean; anonymous?: boolean } = {}) {
  let lookups = 0;
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://sonarcloud.io");
    if (options.anonymous) expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    else expect(init?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
    expect(init?.redirect).toBe("error");
    if (options.status) return new Response("private error", { status: options.status });
    switch (url.pathname) {
      case "/api/project_analyses/search":
        expect(url.searchParams.get("project")).toBe(binding.project);
        expect(url.searchParams.get("branch")).toBe(binding.branch);
        return Response.json({ analyses: [{ key: options.changed && ++lookups > 1 ? "second" : "first", date: "2026-12-22T17:00:00Z",
          ...(options.missing ? {} : { revision: options.revision ?? commit }) }] });
      case "/api/qualitygates/project_status":
        expect(url.searchParams.get("analysisId")).toBe("first");
        return Response.json({ projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_code_smells", actualValue: "4", errorThreshold: "2" }] } });
      case "/api/measures/component":
        return Response.json({ component: { key: binding.project, measures: [{ metric: "code_smells", value: "4" }, { metric: "sqale_rating", value: "2.0" }] } });
      case "/api/issues/search":
        return Response.json({ paging: { total: 4 }, issues: [{ project: binding.project, rule: "typescript:S100", severity: "MAJOR", message: "private text" },
          { project: "other", rule: "private-rule", severity: "MAJOR" }] });
      default: throw new Error("Unexpected endpoint");
    }
  });
}

it("binds Sonar gate, metrics and issues to the pinned baseline and projects only aggregate information", async () => {
  const result = await readSonar(binding, commit, token, signal(), responses());
  expect(result).toMatchObject({ status: "matched", requestedRevision: commit, candidateVerified: false, analysisId: "first", gate: "ERROR",
    failedConditions: [{ metric: "new_code_smells", actual: "4", threshold: "2" }], issueTotal: 4, issuesTruncated: true,
    metrics: { code_smells: 4, sqale_rating: 2 }, issues: [{ rule: "typescript:S100", severity: "MAJOR" }] });
  expect(JSON.stringify(result)).not.toMatch(/private text|private-rule|fixture-secret-token/);
  expect(sonarProjection(result)).toMatchObject({ severity: { MAJOR: 1 }, candidateVerified: false });
  expect(sonarProjection({ ...result, binding: { ...binding, scope: "archpilot" } })).toBeUndefined();
});

it.each([[{ revision: "b".repeat(40) }, "REVISION_MISMATCH"], [{ changed: true }, "ANALYSIS_CHANGED"],
  [{ status: 401 }, "AUTH_FAILED"], [{ status: 429 }, "RATE_LIMITED"], [{ status: 404 }, "MISSING_EVIDENCE"],
  [{ missing: true }, "MISSING_EVIDENCE"], [{ status: 503 }, "UNAVAILABLE"]] as const)("fails closed for Sonar response %j", async (options, reason) => {
  const result = await readSonar(binding, commit, token, signal(), responses(options));
  expect(result).toMatchObject({ status: "unavailable", reason, candidateVerified: false });
  expect(result).not.toHaveProperty("gate");
});

it("does not use ArchPilot's own gate for target verification or fetch without credentials", async () => {
  const request = responses();
  await expect(readSonar(binding, commit, undefined, signal(), request)).resolves.toMatchObject({ reason: "NOT_CONFIGURED" });
  await expect(readSonar({ ...binding, project: ownSonarProject }, commit, token, signal(), request)).resolves.toMatchObject({ reason: "MISSING_EVIDENCE" });
  expect(request).not.toHaveBeenCalled();
  expect(() => loadConfig({ ARCHPILOT_SONAR_TARGETS: JSON.stringify({ shop: binding }) })).toThrow("ARCHPILOT_SONAR_TARGETS");
});

it.each([commit, "b".repeat(40)])("retains only commit-matched Sonar evidence in a read-only scan (%s)", async revision => {
  const config = loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", ARCHPILOT_APPROVED_REPOSITORIES: '{"shop":{"kind":"github","slug":"example/shop"}}',
    ARCHPILOT_SONAR_TARGETS: '{"shop":{"project":"org_target","branch":"main"}}' });
  const request = responses({ revision, anonymous: true });
  const scan = scanFixture();
  const app = buildApp(config, { architectureScan: (alias, source, revision, options) => scan(alias, source, revision === "main" ? commit : revision, options),
    sonarBaseline: (b, sha, key, abort) => readSonarBaseline(b, sha, key, abort, request) });
  try {
    const post = await app.inject({ method: "POST", url: "/repository-scans", payload: { repository: "shop", revision: "main" } });
    expect(post.statusCode).toBe(201);
    const inventory = await app.inject(post.headers.location!);
    const baseline = inventory.json().sonarBaseline;
    expect(request).toHaveBeenCalledTimes(revision === commit ? 2 : 1);
    expect(inventory.body).not.toContain(token);
    expect(baseline).toMatchObject({ project: binding.project, requestedRevision: commit, candidateVerified: false });
    if (revision === commit) expect(baseline).toMatchObject({ status: "matched", analyzedRevision: commit, gate: "ERROR", analysisId: "first" });
    else {
      expect(baseline).toMatchObject({ status: "unavailable", reason: "REVISION_MISMATCH" });
      expect(baseline).not.toHaveProperty("gate");
    }
  } finally { await app.close(); }
});

it("finds the latest persisted evidence for each exact approved binding outside the global history window", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-sonar-history-"));
  const base = fixtureConfig(root);
  const shop = base.architecture.sources.get("shop")!;
  const busy = { kind: "github", slug: "example/busy" } as const;
  const previous = { kind: "github", slug: "example/previous-shop" } as const;
  const busyBinding = { ...binding, project: "org_busy" };
  const config = { ...base, gemini: { ...base.gemini, apiKey: undefined },
    architecture: { ...base.architecture, sources: new Map([["shop", shop], ["busy", busy]]) },
    sonar: { targets: new Map([["shop", binding], ["busy", busyBinding]]), token } };
  const request = vi.fn();
  const app = buildApp(config, { workflow: { request } });
  const db = new RunStore(root, []);
  let sequence = 0;
  const at = (day: number) => `2026-10-${String(day).padStart(2, "0")}T00:00:00.000Z`;
  const observed = (sonarBinding: SonarBinding, observedAt: string, gate: "OK" | "ERROR", revision = commit): Extract<SonarEvidence, { status: "matched" }> => ({
    binding: sonarBinding, observedAt, analyzedAt: at(1), requestedRevision: revision, analyzedRevision: revision, status: "matched", gate,
    analysisId: "private-fixture-analysis-id", candidateVerified: false, failedConditions: [], metrics: {}, issueTotal: 0, issues: [], issuesTruncated: false
  });
  function seed(repository: string, source: typeof shop, createdAt: string, sonarBinding: SonarBinding, sonarEvidence?: SonarEvidence) {
    const id = (++sequence).toString(16).padStart(64, "0");
    db.enqueue({ id, repository, sourceId: sourceId(source), createdAt, updatedAt: createdAt, commit: sonarEvidence?.requestedRevision ?? commit,
      status: "succeeded", policyId: "fixture", model: config.gemini.model, requestBudget: 4, timeoutMs: 30_000,
      executions: 1, memory: {}, activity: [], requests: [], taskIds: [], sonarBinding, sonarEvidence });
    return id;
  }
  try {
    let expectedId: string;
    try {
      expectedId = seed("shop", shop, at(1), binding, observed(binding, at(8), "OK"));
      seed("shop", shop, at(2), binding, observed(binding, at(7), "ERROR"));
      seed("shop", previous, at(3), binding, observed(binding, at(10), "ERROR"));
      for (const wrong of [{ ...binding, project: "different" }, { ...binding, branch: "other" }, { ...binding, scope: "archpilot" }] as const) {
        seed("shop", shop, at(3), wrong, observed(wrong, at(10), "ERROR"));
        seed("shop", shop, at(3), binding, observed(wrong, at(10), "ERROR"));
      }
      seed("shop", shop, at(3), { ...binding, branch: "other" }, observed(binding, at(10), "ERROR"));
      seed("shop", shop, at(3), binding, { ...observed(binding, at(10), "ERROR"), analyzedRevision: "c".repeat(40) });
      seed("busy", busy, at(3), busyBinding, observed(busyBinding, at(9), "ERROR", "b".repeat(40)));
      for (let i = 0; i < 51; i++) seed("busy", busy, at(4), busyBinding);
    } finally { db.close(); }
    const history = (await app.inject("/architecture-workflows")).json().workflows;
    expect(history).toHaveLength(50);
    expect(history).not.toContainEqual(expect.objectContaining({ jobId: expectedId }));
    expect(history.every((job: { repository: string }) => job.repository === "busy")).toBe(true);
    const response = await app.inject("/integrations");
    expect(response.statusCode).toBe(200);
    expect(response.json().sonar.targets).toMatchObject([
      { alias: "shop", status: "passing", gate: "OK", requestedRevision: commit, observedAt: at(8), evidenceSource: "persisted_workflow",
        reachable: true, analyzed: true, candidateVerified: false },
      { alias: "busy", status: "failed", gate: "ERROR", requestedRevision: "b".repeat(40), observedAt: at(9), evidenceSource: "persisted_workflow",
        reachable: true, analyzed: true, candidateVerified: false }
    ]);
    expect(response.body).not.toMatch(/private-fixture-analysis-id|fixture-secret-token|previous-shop/);
    expect(request).not.toHaveBeenCalled();
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

it("persists target baseline evidence and informs the Guardian without leaking identifiers", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-sonar-workflow-"));
  const base = fixtureConfig(root);
  const config = { ...base, sonar: { targets: new Map([["shop", binding]]), token } };
  const request = vi.fn(modelFixture());
  const service = new ArchitectureWorkflows(config, { request, scan: scanFixture(), sonar: (b, sha, key, abort) => readSonar(b, sha, key, abort, responses()) });
  try {
    const { jobId } = service.start("shop", commit, true);
    await service.wait();
    const status = service.status(jobId);
    expect(status.status).toBe("succeeded");
    expect(status.activity).toContainEqual(expect.objectContaining({ node: "scan", event: "sonar.matched" }));
    expect((await service.report(jobId)).sonar).toMatchObject({ target: { status: "matched", gate: "ERROR" }, candidate: "not_independently_analyzed" });
    const guardian = String(request.mock.calls.at(-1)?.[1]?.body);
    expect(guardian).toContain("sonarBaseline");
    expect(guardian).not.toMatch(/org_target|fixture-secret-token|typescript:S100|private text/);
  } finally { await service.close(); await rm(root, { recursive: true, force: true }); }
}, 15_000);
