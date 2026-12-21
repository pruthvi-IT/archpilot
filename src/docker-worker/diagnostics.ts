export const model = "gemini-3.5-flash-lite";
export const completionPath = "/v1/chat/completions";
export const relaySocket = "/relay/model.sock";
export const responseLimit = 1024 * 1024;
export const relayFailureCodes = ["RELAY_ROUTE", "RELAY_BUSY", "REQUEST_TOO_LARGE", "REQUEST_READ_FAILED",
  "REQUEST_JSON", "REQUEST_MODEL", "REQUEST_MESSAGES", "REQUEST_TOOLS", "REQUEST_STREAM",
  "UPSTREAM_HTTP", "UPSTREAM_TIMEOUT", "UPSTREAM_TRANSPORT", "UPSTREAM_CONTENT_TYPE",
  "UPSTREAM_RESPONSE_LIMIT", "UPSTREAM_RESPONSE_REJECTED", "RELAY_UNREACHABLE"] as const;

type RelayCode = typeof relayFailureCodes[number];
export function relayFailureCode(value: unknown): value is RelayCode {
  return relayFailureCodes.some(code => code === value);
}

export function httpStatus(value: unknown) {
  const status = typeof value === "number" ? value : typeof value === "string" && /^[1-5]\d\d$/.test(value) ? Number(value) : 0;
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

export class BodyTooLarge extends Error {}

export async function boundedText(body: AsyncIterable<Uint8Array>, limit: number) {
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function completionText(data: string, stream: boolean) {
  if (!stream) {
    const value = JSON.parse(data)?.choices?.[0]?.message?.content;
    return typeof value === "string" ? value : "";
  }
  let text = "";
  for (const event of data.split(/\r?\n\r?\n/)) {
    const payload = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!payload || payload === "[DONE]") continue;
    const delta = JSON.parse(payload)?.choices?.[0]?.delta?.content;
    if (typeof delta === "string") text += delta;
  }
  return text;
}

export async function generationReceipt(stream: boolean, send: (payload: string) => Promise<Response>) {
  const response = await send(JSON.stringify({ model, stream,
    messages: [{ role: "user", content: "Reply with exactly ARCHPILOT_OK and no other text." }] }));
  const upstreamStatus = httpStatus(response.headers.get("x-archpilot-upstream-status"));
  const base = { wire: stream ? "sse" : "json", httpStatus: response.status, upstreamStatus };
  const failure = response.headers.get("x-archpilot-relay-code");
  if (!response.ok) {
    await response.body?.cancel();
    return { ...base, status: "failed", code: relayFailureCode(failure) ? failure : "RELAY_HTTP" };
  }
  try {
    const expected = stream ? "text/event-stream" : "application/json";
    if (!response.body || response.headers.get("content-type")?.split(";", 1)[0] !== expected) {
      await response.body?.cancel();
      return { ...base, status: "failed", code: "GENERATION_CONTENT_TYPE" };
    }
    const text = completionText(await boundedText(response.body.values(), responseLimit), stream);
    return text.trim() === "ARCHPILOT_OK" ? { ...base, status: "verified" }
      : { ...base, status: "failed", code: "GENERATION_UNEXPECTED_RESULT" };
  } catch {
    return { ...base, status: "failed", code: "GENERATION_INVALID_RESPONSE" };
  }
}

export async function runGenerationStage(stage: string, send: (payload: string) => Promise<Response>) {
  for (const stream of [false, true]) {
    const receipt = await generationReceipt(stream, send).catch(() => ({ wire: stream ? "sse" : "json",
      status: "failed", code: "RELAY_UNREACHABLE" }));
    console.log(JSON.stringify({ stage, ...receipt }));
    if (receipt.status !== "verified") { process.exitCode = 1; return; }
  }
}
