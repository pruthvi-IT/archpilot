import { expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { checkOmegaTirion } from "../src/omega-tirion.js";
import { runTirionWorker, WorkerError } from "../src/tirion.js";

const config = loadConfig({ ARCHPILOT_TIRION_EXECUTABLE: process.execPath, GEMINI_API_KEY: "fixture-secret" });

function completion(message: object, finishReason = "tool_calls") {
  return vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    id: "fixture-completion",
    choices: [{ index: 0, message, finish_reason: finishReason }]
  }));
}

function toolCompletion(job: string) {
  return completion({ role: "assistant", tool_calls: [{
    id: "fixture-tool",
    type: "function",
    function: { name: "tirion_connectivity_probe", arguments: JSON.stringify({ job }) }
  }] });
}

it("executes exactly one fixed worker probe through the real Omega SDK tool loop", async () => {
  const request = toolCompletion("connectivity");
  const runner = vi.fn().mockResolvedValue({ stdout: JSON.stringify({
    schema_version: 1, exit_code: 0, exit_classification: "success", model_steps: 1,
    session_id: "private-fixture-session", final_text: "fixture-secret", structured_output: { status: "ok" }
  }) });
  const dockerConfig = { ...config, tirion: { ...config.tirion, executable: undefined, dockerExecutable: process.execPath } };
  const result = await checkOmegaTirion(dockerConfig, request,
    (workerConfig, intent) => runTirionWorker(workerConfig, intent, runner, { GEMINI_API_KEY: config.gemini.apiKey }));
  expect(result).toEqual({ status: "verified", repositoryWrites: "blocked", isolation: "not_verified",
    tool: "tirion_connectivity_probe", traceId: expect.any(String) });
  expect(runner).toHaveBeenCalledTimes(1);
  expect(runner.mock.calls[0][1]).toEqual(expect.arrayContaining(["compose", "worker", "probe"]));
  expect(JSON.stringify(runner.mock.calls)).not.toContain("fixture-secret");
  expect(JSON.stringify(result)).not.toMatch(/fixture-secret|private-fixture-session/);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  expect(init?.redirect).toBe("error");
  expect(JSON.parse(String(init?.body))).toMatchObject({ tools: [{ function: { name: "tirion_connectivity_probe" } }] });
});

it.each([
  toolCompletion("modify"), completion({ role: "assistant", content: '{"status":"verified"}' }, "stop")
])("does not launch a worker or trust a receipt claimed by model text or another job", async request => {
  const worker = vi.fn<typeof runTirionWorker>();
  await expect(checkOmegaTirion(config, request, worker)).rejects.toMatchObject({ code: "NO_WORKER_RECEIPT" });
  expect(worker).not.toHaveBeenCalled();
});

it("reports permission denial from the invoked worker without exposing provider output", async () => {
  const worker = vi.fn<typeof runTirionWorker>().mockRejectedValue(new WorkerError("PERMISSION_DENIED"));
  await expect(checkOmegaTirion(config, toolCompletion("connectivity"), worker))
    .rejects.toMatchObject({ code: "PERMISSION_DENIED", message: "Tirion worker: PERMISSION_DENIED" });
  expect(worker).toHaveBeenCalledExactlyOnceWith(config.tirion, "probe");
});

it("rejects missing config and redacts transport exceptions", async () => {
  const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("fixture-secret"));
  await expect(checkOmegaTirion(loadConfig({}), request)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  await expect(checkOmegaTirion({ ...config, gemini: { ...config.gemini, apiKey: undefined } }, request))
    .rejects.toMatchObject({ code: "GEMINI_NOT_CONFIGURED" });
  expect(request).not.toHaveBeenCalled();
  await expect(checkOmegaTirion(config, request))
    .rejects.toMatchObject({ code: "OMEGA_RUN_FAILED", message: "Omega-to-Tirion: OMEGA_RUN_FAILED" });
});
