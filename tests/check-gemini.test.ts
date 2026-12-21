import { expect, it, vi } from "vitest";
import { checkGemini } from "../scripts/check-gemini.js";

const env = { OMEGA_MODEL: "google:gemini-fixture", GEMINI_API_KEY: "fixture-key" };
const metadata = () => Response.json({
  name: "models/gemini-fixture",
  supportedGenerationMethods: ["generateContent"]
});

function completion(message: object, finishReason: string) {
  return Response.json({
    id: "fixture-completion",
    choices: [{ index: 0, message, finish_reason: finishReason }]
  });
}

it("runs the real Omega provider and tool loop against fixture responses", async () => {
  const fetchFixture = vi.fn<typeof fetch>()
    .mockImplementationOnce(async () => metadata())
    .mockResolvedValueOnce(completion({ role: "assistant", tool_calls: [{
      id: "fixture-add",
      type: "function",
      function: { name: "add", arguments: '{"a":27,"b":15}' }
    }] }, "tool_calls"));

  await expect(checkGemini(env, fetchFixture)).resolves.toMatchObject({
    model: env.OMEGA_MODEL, metadataStatus: 200, completionStatuses: [200], tool: "add", sum: 42
  });
  expect(fetchFixture.mock.calls.map(([url]) => url)).toEqual([
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture",
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
  ]);
  const [metadataRequest, modelRequest] = fetchFixture.mock.calls.map(([, init]) => init);
  expect(new Headers(metadataRequest?.headers).get("x-goog-api-key")).toBe("fixture-key");
  expect(new Headers(modelRequest?.headers).get("authorization")).toBe("Bearer fixture-key");
  expect(JSON.parse(String(modelRequest?.body))).toMatchObject({
    model: "gemini-fixture", tools: [{ type: "function", function: { name: "add" } }]
  });
});

it.each([
  [{ GOOGLE_API_KEY: "fallback-key" }, /GEMINI_API_KEY is missing/],
  [{ ...env, GEMINI_API_KEY: "fixture\ninvalid" }, /GEMINI_API_KEY cannot be used as an HTTP header value/],
  [{ ...env, OMEGA_MODEL: "echo" }, /Set OMEGA_MODEL/]
])("rejects invalid configuration before making requests", async (config, expected) => {
  const fetchFixture = vi.fn<typeof fetch>();
  await expect(checkGemini(config, fetchFixture)).rejects.toThrow(expected);
  expect(fetchFixture).not.toHaveBeenCalled();
});

it("does not call the SDK if Google cannot verify the model", async () => {
  const fetchFixture = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(checkGemini(env, fetchFixture)).rejects.toThrow("Gemini model availability not verified for google:gemini-fixture (HTTP 404).");
  expect(fetchFixture).toHaveBeenCalledTimes(1);
});

it("reports a transport failure without the raw request error", async () => {
  const cause = Object.assign(new Error("Do not print this cause"), { code: "ECONNRESET" });
  const fetchFixture = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("fetch failed", { cause }));
  await expect(checkGemini(env, fetchFixture)).rejects.toThrow(new Error(
    "Gemini model availability not verified for google:gemini-fixture (connection reset)."
  ));
});

it("identifies a rejected credential header without showing its value", async () => {
  const cause = Object.assign(new Error("invalid x-goog-api-key header"), { code: "UND_ERR_INVALID_ARG" });
  const fetchFixture = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("fetch failed", { cause }));
  await expect(checkGemini(env, fetchFixture)).rejects.toThrow("HTTP client rejected the GEMINI_API_KEY header before sending the request");
});

it("reports a generation rejection without the vendor body", async () => {
  const fetchFixture = vi.fn<typeof fetch>()
    .mockImplementationOnce(async () => metadata())
    .mockResolvedValueOnce(new Response("Do not print this body", { status: 429 }));
  await expect(checkGemini(env, fetchFixture)).rejects.toThrow(new Error(
    "Google verified google:gemini-fixture supports generateContent (HTTP 200). Omega SDK model/tool run failed (HTTP 429)."
  ));
});

it("rejects an executed tool with the wrong sum", async () => {
  const fetchFixture = vi.fn<typeof fetch>()
    .mockImplementationOnce(async () => metadata())
    .mockResolvedValueOnce(completion({ role: "assistant", tool_calls: [{
      id: "fixture-add",
      type: "function",
      function: { name: "add", arguments: '{"a":27,"b":14}' }
    }] }, "tool_calls"));
  await expect(checkGemini(env, fetchFixture)).rejects.toThrow("tool receipt: not verified");
});

it("rejects a correct answer without an executed tool receipt", async () => {
  const fetchFixture = vi.fn<typeof fetch>()
    .mockImplementationOnce(async () => metadata())
    .mockResolvedValueOnce(completion({ role: "assistant", content: "42" }, "stop"));
  await expect(checkGemini(env, fetchFixture)).rejects.toThrow("Omega SDK did not verify one add call returning 42.");
});
