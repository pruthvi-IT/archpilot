import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";
import { ownSonarProject, readSonar, sonarProjection } from "../src/sonar.js";
import { commit, fixtureConfig, modelFixture, scanFixture } from "./fixtures/workflow-fixture.js";

const binding = { project: "org_target", branch: "main", scope: "target" } as const;
const token = "fixture-secret-token";
const signal = () => AbortSignal.timeout(5000);
function responses(options: { revision?: string; changed?: boolean; status?: number; missing?: boolean } = {}) {
  let lookups = 0;
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://sonarcloud.io");
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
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
