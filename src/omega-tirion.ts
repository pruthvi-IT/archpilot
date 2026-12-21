import { createProviderFromModel } from "@future-agi/omega-core";
import { runAgent, tool } from "@future-agi/omega-sdk";
import type { AppConfig } from "./config.js";
import { runTirionWorker, WorkerError } from "./tirion.js";

const toolName = "tirion_connectivity_probe";
const completionsUrl = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

type IntegrationCode = "GEMINI_NOT_CONFIGURED" | "OMEGA_RUN_FAILED" | "NO_WORKER_RECEIPT";
export class OmegaTirionError extends Error {
  constructor(readonly code: IntegrationCode) { super(`Omega-to-Tirion: ${code}`); }
}

export async function checkOmegaTirion(config: AppConfig, request = globalThis.fetch, worker = runTirionWorker) {
  const { apiKey, model } = config.gemini;
  if (!config.tirion.executable && !config.tirion.dockerExecutable) throw new WorkerError("NOT_CONFIGURED");
  if (!apiKey) throw new OmegaTirionError("GEMINI_NOT_CONFIGURED");

  let invoked = false;
  let verified = false;
  let workerFailure: WorkerError | undefined;
  const probe = tool({
    name: toolName,
    description: "Check Tirion connectivity without tools, repository access or modifications.",
    inputSchema: { job: "string" },
    execute: async (input: { job: string }) => {
      // Omega includes callId in the runtime arguments. It is never forwarded to the child.
      if (invoked || input?.job !== "connectivity" || Object.keys(input).some(key => key !== "job" && key !== "callId")) {
        return { status: "rejected" };
      }
      invoked = true;
      try {
        const receipt = await worker(config.tirion, "probe");
        verified = receipt.status === "verified" && receipt.repositoryWrites === "blocked";
        return { status: verified ? "verified" : "failed" };
      } catch (error) {
        workerFailure = error instanceof WorkerError ? error : new WorkerError("RUN_FAILED");
        return { status: "failed" };
      }
    }
  });

  let result: Awaited<ReturnType<typeof runAgent>>;
  try {
    const provider = createProviderFromModel(model, {
      env: { GEMINI_API_KEY: apiKey }, oneKey: false, retry: false,
      fetch: (url, init) => {
        if (String(url) !== completionsUrl) throw new OmegaTirionError("OMEGA_RUN_FAILED");
        return request(url, { ...init, redirect: "error" });
      }
    });
    result = await runAgent({
      name: "ArchPilot Tirion connectivity check",
      instructions: "Call tirion_connectivity_probe exactly once with job=connectivity. Do not answer without calling the tool.",
      model, tools: [probe], toolUseBehavior: "stop_on_first_tool"
    }, "Run the fixed Tirion connectivity diagnostic.", {
      providers: [provider], streaming: "off",
      run: { maxToolCalls: 1, signal: AbortSignal.timeout((config.tirion.timeoutSeconds + 25) * 1000) }
    });
  } catch {
    throw workerFailure ?? new OmegaTirionError("OMEGA_RUN_FAILED");
  }

  const [receipt] = result.toolResults;
  if (result.toolResults.length !== 1 || !receipt.ok || receipt.name !== toolName || !invoked) {
    throw new OmegaTirionError("NO_WORKER_RECEIPT");
  }
  if (workerFailure) throw workerFailure;
  if (!verified) throw new OmegaTirionError("NO_WORKER_RECEIPT");
  return { status: "verified", repositoryWrites: "blocked", isolation: "not_verified",
    tool: toolName, traceId: result.traceId } as const;
}
