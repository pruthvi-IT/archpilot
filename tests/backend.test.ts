import { Writable } from "node:stream";
import { expect, it, vi } from "vitest";
import Fastify from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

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
      tirion: { status: "disabled", repositoryWrites: "blocked", isolation: "not_verified" }
    });
    expect(probe).not.toHaveBeenCalled();
  } finally { await app.close(); }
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
