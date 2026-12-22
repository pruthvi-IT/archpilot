import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import Fastify from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { commit, fixtureConfig, scanFixture } from "./fixtures/workflow-fixture.js";

const config = loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", OMEGA_MODEL: "google:gemini-3.5-flash-lite" });

it("serves liveness separately from readiness and does not call an unconfigured integration", async () => {
  const probe = vi.fn();
  const app = buildApp(config, { geminiCheck: probe });
  try {
    expect((await app.inject("/health")).json()).toEqual({ status: "ok" });
    const ready = await app.inject("/ready");
    expect(ready.statusCode).toBe(503);
    expect(ready.json().error).toMatchObject({ code: "NOT_READY", requestId: ready.headers["x-request-id"] });
    expect((await app.inject("/integrations")).json()).toEqual({
      gemini: { status: "not_configured", model: config.gemini.model },
      tirion: { status: "disabled", repositoryWrites: "blocked", isolation: "not_verified" },
      sonar: { status: "not_configured", targets: [] }
    });
    expect(probe).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it("guards dashboard reads and publishes only approved aliases and non-secret Sonar configuration", async () => {
  const app = buildApp({ ...config, architecture: { ...config.architecture, sources: new Map([
    ["shop", { kind: "github", slug: "example/shop" }], ["local", { kind: "local", path: process.cwd() + "-private" }]
  ]) }, sonar: { token: "secret-sonar-token", targets: new Map([["shop", { project: "example_shop", branch: "main", scope: "target" }]]) } });
  try {
    for (const url of ["/repositories", "/architecture-workflows", "/shifts/latest", "/shifts/latest/report", "/integrations"]) {
      expect((await app.inject({ url, headers: { origin: "http://localhost:5173" } })).statusCode).toBe(403);
      expect((await app.inject({ url, headers: { host: "example.test" } })).statusCode).toBe(403);
    }
    const repositories = (await app.inject("/repositories")).json();
    expect(repositories).toEqual({ repositories: [{ alias: "shop", kind: "github" }, { alias: "local", kind: "local" }] });
    const integrations = await app.inject("/integrations");
    expect(integrations.body).not.toContain("secret-sonar-token");
    expect(integrations.json().sonar.targets[0]).toMatchObject({ status: "configured", reachable: null, analyzed: null, evidenceSource: null, candidateVerified: false });
  } finally { await app.close(); }
});

it.each(["corrupt", "missing schema"])("keeps scan-only startup available with %s workflow storage", async kind => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-optional-store-"));
  const path = join(root, "workflow.sqlite");
  const base = fixtureConfig(root);
  const config = { ...base, gemini: { ...base.gemini, apiKey: undefined }, sonar: { token: "fixture-sonar-token",
    targets: new Map([["shop", { project: "example_shop", branch: "main", scope: "target" } as const]]) } };
  const request = vi.fn();
  const geminiCheck = vi.fn();
  const architectureScan = vi.fn(scanFixture());
  const sonarBaseline = vi.fn(async (binding, requestedRevision) => ({ binding, requestedRevision,
    status: "unavailable" as const, reason: "MISSING_EVIDENCE" as const, observedAt: new Date().toISOString(), candidateVerified: false as const }));
  const app = buildApp(config, { geminiCheck, architectureScan, sonarBaseline, workflow: { request } });
  try {
    if (kind === "corrupt") await writeFile(path, "not a SQLite database: private fixture");
    else {
      const db = new DatabaseSync(path);
      try { db.exec("CREATE TABLE unrelated (value TEXT)"); } finally { db.close(); }
    }
    const before = await readFile(path);
    expect((await app.inject("/health")).json()).toEqual({ status: "ok" });
    expect((await app.inject("/repositories")).json()).toEqual({ repositories: [{ alias: "shop", kind: "github" }] });
    expect((await app.inject("/shifts/latest")).json()).toEqual({ shift: null });
    const scan = await app.inject({ method: "POST", url: "/repository-scans", payload: { repository: "shop", revision: commit } });
    expect(scan.statusCode).toBe(201);
    expect((await app.inject(scan.headers.location!)).json().repository.commit).toBe(commit);
    expect(architectureScan).toHaveBeenCalledOnce();
    expect(sonarBaseline).toHaveBeenCalledOnce();
    const id = "1".repeat(64);
    for (const url of ["/architecture-workflows", ...["", "/handoffs", "/proposals", "/report"].map(suffix => `/architecture-workflows/${id}${suffix}`)]) {
      const response = await app.inject(url);
      expect(response.statusCode).toBe(503);
      expect(response.json().error).toMatchObject({ code: "WORKFLOW_STORAGE_UNAVAILABLE", requestId: response.headers["x-request-id"] });
      expect(response.body).not.toMatch(/private fixture|workflow\.sqlite/);
    }
    const post = await app.inject({ method: "POST", url: "/architecture-workflows", payload: { repository: "shop", commit, approveModelEvidence: true } });
    expect(post.statusCode).toBe(503);
    expect(post.json().error.code).toBe("WORKFLOW_STORAGE_UNAVAILABLE");
    const integrations = await app.inject("/integrations");
    expect(integrations.statusCode).toBe(200);
    expect(integrations.json().sonar.targets[0]).toMatchObject({ status: "unavailable", reason: "WORKFLOW_STORAGE_UNAVAILABLE",
      reachable: null, analyzed: null, evidenceSource: null, candidateVerified: false });
    expect(geminiCheck).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(await readFile(path)).toEqual(before);
    expect(await readdir(root)).toEqual(["workflow.sqlite"]);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

it("does not degrade to scan-only when the configured workflow runner cannot open storage", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-required-store-"));
  const geminiCheck = vi.fn();
  const request = vi.fn();
  const app = buildApp(fixtureConfig(root), { geminiCheck, workflow: { request } });
  try {
    await writeFile(join(root, "workflow.sqlite"), "not a SQLite database");
    await expect(app.ready()).rejects.toThrow();
    expect(geminiCheck).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});

it("moves from checking to verified only after startup probe success, without probing on GET", async () => {
  const receipt = { model: config.gemini.model, traceId: "trace-fixture", sum: 42, tool: "add",
    metadataStatus: 200, completionStatuses: [200] };
  let finish!: (value: typeof receipt) => void;
  const deferred = new Promise<typeof receipt>(resolve => { finish = resolve; });
  const geminiCheck = vi.fn().mockReturnValue(deferred);
  const app = buildApp({ ...config, gemini: { ...config.gemini, apiKey: "fixture-key" },
    tirion: { ...config.tirion, executable: process.execPath } }, { geminiCheck });
  try {
    expect((await app.inject("/integrations")).json().gemini.status).toBe("checking");
    expect((await app.inject("/ready")).statusCode).toBe(503);
    finish(receipt);
    expect((await app.inject("/ready")).json()).toEqual({ status: "ready" });
    const integrations = await app.inject("/integrations");
    expect(integrations.json()).toMatchObject({ gemini: { status: "verified", traceId: "trace-fixture" },
      tirion: { status: "unverified", repositoryWrites: "blocked" } });
    expect(integrations.body).not.toContain("fixture-key");
    expect(geminiCheck).toHaveBeenCalledExactlyOnceWith({ OMEGA_MODEL: config.gemini.model,
      GEMINI_API_KEY: "fixture-key" }, undefined, expect.any(AbortSignal));
  } finally { finish(receipt); await app.close(); }
});

it("returns safe errors and logs a request ID without raw URLs, headers, or upstream errors", async () => {
  const captured: string[] = [];
  const loggerHost = Fastify({ logger: { stream: new Writable({
    write(chunk, _encoding, callback) { captured.push(chunk.toString()); callback(); }
  }) } });
  const rejected = vi.fn().mockRejectedValue(new Error("vendor-secret"));
  const app = buildApp({ ...config, gemini: { ...config.gemini, apiKey: "fixture-key" } },
    { geminiCheck: rejected, loggerInstance: loggerHost.log });
  app.get("/throw", async () => { throw new Error("handler-secret"); });
  try {
    const response = await app.inject({ url: "/unknown?token=query-secret", headers: {
      "authorization": "header-secret", "x-request-id": "spoofed-id"
    } });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toMatchObject({ code: "NOT_FOUND", requestId: response.headers["x-request-id"] });
    expect(response.headers["cache-control"]).toBe("no-store");
    const failure = await app.inject("/throw");
    expect(failure.statusCode).toBe(500);
    expect(failure.json().error.code).toBe("INTERNAL_ERROR");
    expect((await app.inject("/integrations")).json().gemini.status).toBe("failed");
    const logs = captured.join("");
    expect(logs).toContain(response.headers["x-request-id"]);
    expect(logs).not.toMatch(/vendor-secret|handler-secret|query-secret|header-secret|spoofed-id|fixture-key/);
  } finally { await app.close(); await loggerHost.close(); }
});

it.each([
  [{ ARCHPILOT_PORT: "65536" }, "ARCHPILOT_PORT"],
  [{ ARCHPILOT_PORT: "1e3" }, "ARCHPILOT_PORT"],
  [{ ARCHPILOT_LOG_LEVEL: "trace" }, "ARCHPILOT_LOG_LEVEL"],
  [{ ARCHPILOT_TIRION_TIMEOUT_SECONDS: "4" }, "ARCHPILOT_TIRION_TIMEOUT_SECONDS"],
  [{ ARCHPILOT_TIRION_EXECUTABLE: "tirion" }, "ARCHPILOT_TIRION_EXECUTABLE"],
  [{ ARCHPILOT_TIRION_DOCKER_EXECUTABLE: "docker" }, "ARCHPILOT_TIRION_DOCKER_EXECUTABLE"],
  [{ ARCHPILOT_TIRION_WORKER_HOME: "relative" }, "ARCHPILOT_TIRION_WORKER_HOME"],
  [{ OMEGA_MODEL: "echo" }, "OMEGA_MODEL"],
  [{ GEMINI_API_KEY: "bad\ncredential" }, "GEMINI_API_KEY"]
])("rejects invalid settings without echoing values", (env, name) => {
  expect(() => loadConfig(env)).toThrow(name);
});
