import { createProviderFromModel } from "@future-agi/omega-core";
import { runAgent, tool } from "@future-agi/omega-sdk";
import { readGeminiConfig } from "./config.js";

const googleApi = "https://generativelanguage.googleapis.com/v1beta";
const completionsUrl = `${googleApi}/openai/chat/completions`;

export class GeminiCheckError extends Error {}

export async function checkGemini(env = process.env, request = globalThis.fetch, signal?: AbortSignal) {
  const { model, apiKey } = readGeminiConfig(env);
  if (!apiKey) throw new GeminiCheckError("GEMINI_API_KEY is missing from the runtime environment.");

  const headers = new Headers({ "x-goog-api-key": apiKey });

  const resource = `models/${model.slice("google:".length)}`;
  let metadataStatus: number | undefined;
  let metadataFailure: string | undefined;
  let available = false;
  try {
    const response = await request(`${googleApi}/${resource}`, {
      headers,
      redirect: "error",
      signal: deadline(15_000, signal)
    });
    metadataStatus = response.status;
    if (response.ok) {
      const metadata = await response.json();
      available = metadata?.name === resource && Array.isArray(metadata.supportedGenerationMethods) &&
        metadata.supportedGenerationMethods.includes("generateContent");
    }
  } catch (error) {
    metadataFailure = transportFailure(error);
  }
  if (!available) {
    const reason = metadataFailure ?? httpStatus(metadataStatus);
    throw new GeminiCheckError(`Gemini model availability not verified for ${model} (${reason}).`);
  }

  const add = tool({
    name: "add",
    description: "Add two numbers.",
    inputSchema: { a: "number", b: "number" },
    execute: ({ a, b }: { a: number; b: number }) => ({ sum: a + b })
  });
  const statuses: number[] = [];
  const success = `Google verified ${model} supports generateContent (HTTP ${metadataStatus}).`;
  let result: Awaited<ReturnType<typeof runAgent>>;
  try {
    const provider = createProviderFromModel(model, {
      env: { GEMINI_API_KEY: apiKey },
      oneKey: false,
      retry: false,
      fetch: async (url, init) => {
        // Keep the credential bound to Google's documented endpoint, even if the SDK route changes.
        if (String(url) !== completionsUrl) throw new GeminiCheckError("Unexpected Gemini endpoint.");
        const response = await request(url, { ...init, redirect: "error" });
        statuses.push(response.status);
        return response;
      }
    });
    result = await runAgent({
      name: "ArchPilot Gemini connectivity check",
      instructions: "Call add exactly once with a=27 and b=15. Do not answer without calling the tool.",
      model,
      tools: [add],
      toolUseBehavior: "stop_on_first_tool"
    }, "What is 27 + 15? Use the add tool.", {
      providers: [provider],
      streaming: "off",
      run: { maxToolCalls: 1, signal: deadline(45_000, signal) }
    });
  } catch {
    throw new GeminiCheckError(`${success} Omega SDK model/tool run failed (${httpStatus(statuses.at(-1))}).`);
  }

  const [receipt] = result.toolResults;
  const toolVerified = result.toolResults.length === 1 && receipt.ok && receipt.name === "add" &&
    JSON.stringify(receipt.content) === '{"sum":42}';
  if (!toolVerified || statuses.length !== 1 || statuses[0] !== 200) {
    throw new GeminiCheckError(`${success} Omega SDK did not verify one add call returning 42. ` +
      `Completion statuses: ${statuses.join(", ") || "none"}; tool receipt: ${toolVerified ? "verified" : "not verified"}.`);
  }
  return { model, metadataStatus, completionStatuses: statuses, tool: "add", sum: 42, traceId: result.traceId };
}

function deadline(milliseconds: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function transportFailure(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") return "request timed out";
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error && "code" in cause) {
    switch (cause.code) {
      case "UND_ERR_INVALID_ARG":
        if (cause.message === "invalid x-goog-api-key header") {
          return "HTTP client rejected the GEMINI_API_KEY header before sending the request";
        }
        return undefined;
      case "ENOTFOUND":
      case "EAI_AGAIN": return "DNS lookup failed";
      case "ECONNREFUSED": return "connection refused";
      case "ECONNRESET": return "connection reset";
      case "UND_ERR_CONNECT_TIMEOUT": return "connection timed out";
      case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      case "SELF_SIGNED_CERT_IN_CHAIN":
      case "CERT_HAS_EXPIRED": return "TLS certificate verification failed";
    }
  }
  return undefined;
}

function httpStatus(status?: number) {
  return status === undefined ? "no HTTP response recorded" : `HTTP ${status}`;
}
