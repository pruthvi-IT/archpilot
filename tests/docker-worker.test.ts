import { expect, it, vi } from "vitest";
import { createModelRelay } from "../src/docker-worker/gateway.js";
import { generationReceipt, runGenerationStage } from "../src/docker-worker/diagnostics.js";
import { configPreflight, jobOptions, prepareWorkerHomes, relayEvidence, safeEnvelope, safeFailure, sandboxPreflight, stage3Evidence,
  tirionArgs, verifyTextResult, workerGit } from "../src/docker-worker/worker.js";

const key = "synthetic_credential_not_real_01234";
const model = "gemini-3.5-flash-lite";
const path = "/v1/chat/completions";

async function* body(payload: unknown) { yield Buffer.from(JSON.stringify(payload)); }
const messages = [{ role: "user", content: "fixture" }];

it("uses the image Git executable and a fixed child search path, ignoring the inherited PATH", () => {
  vi.stubEnv("PATH", "/workspace");
  try {
    const run = vi.fn<NonNullable<Parameters<typeof workerGit>[1]>>();
    workerGit(["status"], run);
    expect(run).toHaveBeenCalledOnce();
    const [file, args, { cwd, env }] = run.mock.calls[0];
    expect({ file, args, cwd, path: env?.PATH, home: env?.HOME, tirionHome: env?.TIRION_HOME }).toEqual({
      file: "/usr/bin/git", args: ["status"], cwd: "/workspace", path: "/usr/local/bin:/usr/bin:/bin",
      home: "/worker-state/home", tirionHome: "/worker-state/tirion"
    });
  } finally { vi.unstubAllEnvs(); }
});

it("requires an owned private state mount and refuses existing home paths", () => {
  const directory = { isDirectory: () => true, uid: 1000, mode: 0o40700 };
  const stat = vi.fn(() => directory);
  const mkdir = vi.fn();
  prepareWorkerHomes({ stat, mkdir });
  expect(stat).toHaveBeenCalledExactlyOnceWith("/worker-state");
  expect(mkdir.mock.calls).toEqual([["/worker-state/home", { mode: 0o700 }], ["/worker-state/tirion", { mode: 0o700 }]]);
  for (const unsafe of [{ ...directory, uid: 0 }, { ...directory, mode: 0o40777 }, { ...directory, isDirectory: () => false }]) {
    mkdir.mockClear();
    stat.mockReturnValueOnce(unsafe);
    expect(() => prepareWorkerHomes({ stat, mkdir })).toThrow("Unsafe worker state directory");
    expect(mkdir).not.toHaveBeenCalled();
  }
  const exists = Object.assign(new Error("Already exists"), { code: "EEXIST" });
  mkdir.mockImplementationOnce(() => { throw exists; });
  expect(() => prepareWorkerHomes({ stat, mkdir })).toThrow(exists);
  expect(mkdir).toHaveBeenCalledOnce();
});

it("sends only selected fields to the fixed Gemini endpoint and projects the response headers", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [] }, { headers: { "x-extra": key } }));
  const relay = createModelRelay(key, request);
  const response = await relay("POST", path, body({ model, messages, stream: false,
    endpoint: "https://example.invalid", headers: { authorization: "spoof" } }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ choices: [] });
  expect(response.headers.has("x-extra")).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { authorization: `Bearer ${key}` } });
  expect(JSON.parse(String(init?.body))).toEqual({ model, messages, stream: false });
});

it("refuses arbitrary paths, methods, models, server tools and oversized input without outbound requests", async () => {
  const request = vi.fn<typeof fetch>();
  const relay = createModelRelay(key, request);
  expect(await (await relay("GET", "/v1/models", body(null))).json()).toMatchObject({ data: [{ id: model }] });
  expect((await relay("POST", `${path}?override=1`, body({ model, messages }))).status).toBe(404);
  expect((await relay("CONNECT", path, body({ model, messages }))).status).toBe(404);
  expect((await relay("POST", path, body({ model: "other", messages }))).status).toBe(400);
  expect((await relay("POST", path, body({ model, messages, tools: [{ type: "web_search" }] }))).status).toBe(400);
  expect((await relay("POST", path, body({ model, messages: [{ role: "user",
    content: [{ type: "image_url", image_url: { url: "https://example.invalid/fixture" } }] }] }))).status).toBe(400);
  expect((await relay("POST", path, body({ model, messages: ["x".repeat(300_000)] }))).status).toBe(413);
  expect(request).not.toHaveBeenCalled();
});

it("does not return provider errors, echoed credentials, or oversized output", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ key }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ key }))
    .mockResolvedValueOnce(Response.json({ data: "x".repeat(1_100_000) }));
  const relay = createModelRelay(key, request);
  for (const expected of [401, 502, 413]) {
    const response = await relay("POST", path, body({ model, messages }));
    expect(response.status).toBe(expected);
    expect(await response.text()).not.toContain(key);
  }
  expect(() => createModelRelay("invalid key", request)).toThrow("SECRET_INVALID_FORMAT");
});

it("reports bounded request validation categories and the original upstream HTTP status", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ message: key }, { status: 429 }));
  const relay = createModelRelay(key, request);
  for (const [payload, code] of [[{ model: 'wrong', messages }, 'REQUEST_MODEL'],
    [{ model, messages: null }, 'REQUEST_MESSAGES'], [{ model, messages, tools: [{}] }, 'REQUEST_TOOLS'],
    [{ model, messages, stream: 'true' }, 'REQUEST_STREAM']]) {
    const response = await relay("POST", path, body(payload));
    expect(response.headers.get("x-archpilot-relay-code")).toBe(code);
    expect(response.headers.get("x-archpilot-upstream-status")).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
  const response = await relay("POST", path, body({ model, messages }));
  expect(response.status).toBe(502);
  expect(response.headers.get("x-archpilot-relay-code")).toBe("UPSTREAM_HTTP");
  expect(response.headers.get("x-archpilot-upstream-status")).toBe("429");
  expect(await response.text()).not.toContain(key);
});

it("forwards function definitions and output schema fields unchanged and classifies timeout or wrong upstream media", async () => {
  const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new DOMException(key, "TimeoutError"))
    .mockResolvedValueOnce(new Response(key, { headers: { "content-type": "text/plain" } }));
  const relay = createModelRelay(key, request);
  const tools = [{ type: "function", function: { name: "write_file", parameters: { type: "object" } } }];
  const response_format = { type: "json_schema", json_schema: { name: "fixture", schema: { type: "object" } } };
  const input = { model, messages, tools, tool_choice: "auto", response_format, stream: true };
  const timeout = await relay("POST", path, body(input));
  expect(timeout.status).toBe(504);
  expect(timeout.headers.get("x-archpilot-relay-code")).toBe("UPSTREAM_TIMEOUT");
  expect(await timeout.text()).not.toContain(key);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual(input);
  const wrongType = await relay("POST", path, body(input));
  expect(wrongType.headers.get("x-archpilot-relay-code")).toBe("UPSTREAM_CONTENT_TYPE");
  expect(wrongType.headers.get("x-archpilot-upstream-status")).toBe("200");
  expect(await wrongType.text()).not.toContain(key);
});

it("checks real generation content in both wire formats and distinguishes metadata or malformed SSE from success", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
    choices: [{ message: { content: "ARCHPILOT_OK" } }]
  })).mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"ARCHPILOT_"}}]}\r\n\r\n' +
    'data: {"choices":[{"delta":{"content":"OK"}}]}\r\n\r\ndata: [DONE]\r\n\r\n', {
    headers: { "content-type": "text/event-stream" }
  }));
  const relay = createModelRelay(key, request);
  async function send(payload: string) { return relay("POST", path, body(JSON.parse(payload))); }
  await expect(generationReceipt(false, send)).resolves.toMatchObject({ status: "verified", wire: "json", upstreamStatus: 200 });
  await expect(generationReceipt(true, send)).resolves.toMatchObject({ status: "verified", wire: "sse", upstreamStatus: 200 });
  expect(JSON.parse(String(request.mock.calls[1][1]?.body)).stream).toBe(true);
  await expect(generationReceipt(false, async () => Response.json({ data: [{ id: model }] })))
    .resolves.toMatchObject({ status: "failed", code: "GENERATION_UNEXPECTED_RESULT" });
  await expect(generationReceipt(true, async () => new Response(`data: ${key}\n\n`, {
    headers: { "content-type": "text/event-stream" }
  }))).resolves.toMatchObject({ status: "failed", code: "GENERATION_INVALID_RESPONSE" });
});

it("stops the wire checks at the first failed generation and emits no response text", async () => {
  const send = vi.fn().mockResolvedValue(new Response(key, { status: 502, headers: {
    "x-archpilot-relay-code": "UPSTREAM_HTTP", "x-archpilot-upstream-status": "403"
  } }));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const originalExitCode = process.exitCode;
  try {
    await runGenerationStage("worker-to-gateway", send);
    expect(send).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({ stage: "worker-to-gateway", wire: "json", status: "failed",
      code: "UPSTREAM_HTTP", httpStatus: 502, upstreamStatus: 403 });
  } finally { process.exitCode = originalExitCode; log.mockRestore(); }
});

it("separates text-only Tirion from schema validation and projects only allowlisted relay evidence", () => {
  expect(jobOptions(["socket-probe"])).toEqual({ job: "socket-probe" });
  expect(jobOptions(["tirion-text", "60"])).toEqual({ job: "tirion-text", limit: 60 });
  expect(tirionArgs("tirion-text", 60)).not.toContain("--output-schema");
  expect(tirionArgs("tirion-text", 60)).toEqual(expect.arrayContaining(["--deny-tool", "*", "fail-on-ask"]));
  const text = { schema_version: 1, exit_code: 0, exit_classification: "success", model_steps: 1, final_text: "ARCHPILOT_OK" };
  expect(() => verifyTextResult(JSON.stringify(text))).not.toThrow();
  expect(() => verifyTextResult(JSON.stringify({ ...text, final_text: key }))).toThrow("Invalid Tirion result");
  expect(() => safeEnvelope(JSON.stringify(text), 1)).toThrow("Invalid Tirion result");
  expect(relayEvidence({ "x-archpilot-relay-code": key, "x-archpilot-upstream-status": "600" }))
    .toEqual({ relayCode: undefined, upstreamStatus: undefined });
});

it("projects a Stage 3 failure without exposing raw Tirion fields or equating model steps with an HTTP request", () => {
  const observation = { generationRequestSeen: false, metadataRequestSeen: true, otherRequestSeen: false };
  const stdout = JSON.stringify({ schema_version: 1, exit_classification: "failure", model_steps: 1,
    sandbox_degraded: false, error: `required shell sandbox unavailable: ${key}`, final_text: key,
    outcome: { reason: key }, session_id: key });
  expect(stage3Evidence(stdout, key, observation)).toEqual({ ...observation, envelope: "v1", tirionExit: "failure",
    modelSteps: 1, sandboxDegraded: false, hint: "TIRION_SANDBOX_HINT" });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(safeFailure({ code: 1, stdout, stderr: key }, undefined, observation)).toBe(1);
    const receipt = log.mock.calls[0][0];
    expect(receipt).not.toContain(key);
    expect(JSON.parse(receipt)).toMatchObject({ stage: "tirion-text", workerCode: "TIRION_REPORTED_FAILURE",
      generationRequestSeen: false, metadataRequestSeen: true, modelSteps: 1 });
  } finally { log.mockRestore(); }
});

it("omits unrecognized Stage 3 fields and keeps only known sandbox diagnostics", () => {
  const requests = { generationRequestSeen: true, metadataRequestSeen: false, otherRequestSeen: false };
  expect(stage3Evidence("{broken", key, requests)).toMatchObject({ ...requests, envelope: "missing_or_invalid" });
  expect(stage3Evidence(JSON.stringify({ schema_version: 1, exit_classification: key, model_steps: -1,
    sandbox_degraded: key }), key, requests)).toMatchObject({ envelope: "v1", tirionExit: undefined, modelSteps: undefined,
    sandboxDegraded: undefined, hint: undefined });
  expect(jobOptions(["tirion-preflight"])).toEqual({ job: "tirion-preflight" });
  expect(sandboxPreflight(JSON.stringify({ schema: 1, data: { checks: [{ name: "sandbox", backend: "linux-bwrap",
    required_mode_supported: false, fallback_reason: key }] } }))).toEqual({ backend: "linux-bwrap", requiredModeSupported: false });
  expect(sandboxPreflight(JSON.stringify({ schema: 1, data: { checks: [{ name: "sandbox", backend: key,
    required_mode_supported: key }] } }))).toEqual({ backend: undefined, requiredModeSupported: undefined });
  const config = (ok: boolean, unread_tiers: string[]) => JSON.stringify({ schema: 1, command: "config.validate",
    data: { ok, unread_tiers } });
  expect(configPreflight(true, config(true, []))).toBe("passed");
  expect(configPreflight(true, config(true, [key]))).toBe("unread_tiers");
  expect(configPreflight(true, config(false, []))).toBe("failed");
  expect(configPreflight(true, '{"ok":true}')).toBe("unrecognized");
});

it("supports only fixed container jobs and keeps the CLI sandbox and approval failure policy", () => {
  expect(jobOptions(["containment"])).toEqual({ job: "containment" });
  expect(jobOptions(["synthetic-edit", "30"])).toEqual({ job: "synthetic-edit", limit: 30 });
  for (const args of [["modify", "30"], ["probe", "121"], ["probe", "1e1"], ["probe", "30", "--allow-network"]]) {
    expect(() => jobOptions(args)).toThrow("Invalid worker job");
  }
  const probe = tirionArgs("probe", 30);
  const edit = tirionArgs("synthetic-edit", 30);
  for (const args of [probe, edit]) {
    expect(args).toEqual(expect.arrayContaining(["--shell-sandbox", "required", "--prompt-permission-mode", "fail-on-ask",
      "result-json", "--output-schema", "--ephemeral"]));
  }
  expect(probe.slice(probe.indexOf("--deny-tool"), probe.indexOf("--deny-tool") + 2)).toEqual(["--deny-tool", "*"]);
  expect(edit.slice(edit.indexOf("--allow-tool"), edit.indexOf("--allow-tool") + 2)).toEqual(["--allow-tool", "write_file"]);
});

it("projects the container result and maps timeout without exposing CLI content", () => {
  const valid = { schema_version: 1, exit_code: 0, exit_classification: "success", model_steps: 1,
    structured_output: { status: "ok" } };
  expect(safeEnvelope(JSON.stringify({ ...valid, final_text: key, session_id: "fixture-id" }), 1)).toEqual(valid);
  expect(() => safeEnvelope(JSON.stringify({ ...valid, sandbox_degraded: true }), 1)).toThrow("Invalid Tirion result");
  expect(() => safeEnvelope(JSON.stringify({ ...valid, model_steps: 2 }), 1)).toThrow("Invalid Tirion result");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(safeFailure({ code: 124, stdout: key })).toBe(143);
    expect(safeFailure({ code: 1, stdout: JSON.stringify({ exit_classification: "permission_fail", key }) })).toBe(1);
    expect(log).toHaveBeenLastCalledWith('{"workerCode":"PERMISSION_DENIED"}');
    expect(safeFailure({ code: 1, stdout: JSON.stringify({ exit_classification: "failure", key }) },
      relayEvidence({ "x-archpilot-relay-code": "REQUEST_TOOLS" }))).toBe(1);
    expect(log).toHaveBeenLastCalledWith('{"workerCode":"MODEL_RELAY_FAILED","relayCode":"REQUEST_TOOLS"}');
  } finally { log.mockRestore(); }
});
