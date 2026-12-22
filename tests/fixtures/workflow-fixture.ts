import { architectureIntelligence } from "../../src/architecture/intelligence.js";
import { mapSnapshot } from "../../src/architecture/inventory.js";
import { defaultPolicy } from "../../src/architecture/policy.js";
import type { scanArchitecture } from "../../src/architecture/service.js";
import { loadConfig } from "../../src/config.js";

export const commit = "a".repeat(40);
export function fixtureConfig(root: string, requestBudget = 8, model = "google:gemini-fixture") {
  return loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", GEMINI_API_KEY: "fixture-key", OMEGA_MODEL: model,
    ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ shop: { kind: "github", slug: "example/private-repo-canary" } }),
    ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES: "shop", ARCHPILOT_WORKFLOW_RUNS_DIR: root,
    ARCHPILOT_WORKFLOW_MODEL_REQUESTS: String(requestBudget) });
}
export function scanFixture(incomplete = false): typeof scanArchitecture {
  return async (alias, source, revision, options) => {
    const files = {
      "pubspec.yaml": "name: private_manifest_canary\n",
      "lib/presentation/private_filename_canary.dart": "import '../data/client.dart';\nvoid a() { print('private source canary'); }",
      "lib/data/client.dart": "class Client {}",
      ...(incomplete && { "lib/core/partial.dart": "import 'missing.dart';" })
    };
    const data = new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
    const session = architectureIntelligence(revision, options.policy ?? defaultPolicy);
    const signal = options.signal ?? new AbortController().signal;
    const inventory = await mapSnapshot({ commit: revision, entries: [...data].map(([path, buffer]) =>
      ({ path, oid: path, size: buffer.length, regular: true })), read: async entry => data.get(entry.oid)! }, signal, session.observe);
    return { repository: { alias, kind: source.kind, identity: "private-identity-canary", commit: revision, scannedAt: new Date().toISOString() },
      analysis: "dart-lexical", ...inventory, intelligence: session.analyze(inventory) };
  };
}

type WireMessage = { role: string; content?: string };
export type WireBody = { stream?: boolean; messages: WireMessage[]; tools?: { function: { name: string } }[];
  tool_choice: { type: "function"; function: { name: string } } };
export function role(body: WireBody) {
  const system = body.messages.filter(message => message.role === "system").map(message => message.content).join(" ");
  if (system.includes("Develop 1–4")) return "strategist";
  if (system.includes("Independently compare")) return "guardian";
  return "auditor";
}
function completion(body: WireBody, delta: object, finish: string) {
  if (!body.stream) return Response.json({ id: "fixture-completion", choices: [{ index: 0,
    message: { role: "assistant", ...delta }, finish_reason: finish }] });
  return new Response(`data: ${JSON.stringify({ id: "fixture-completion", choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] })}\n\n` +
    `data: ${JSON.stringify({ id: "fixture-completion", choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`,
  { headers: { "content-type": "text/event-stream" } });
}
export function modelFixture(options: { before?: (agent: string, body: WireBody) => Response | undefined;
  malformed?: boolean; noTool?: boolean; rejectFirst?: boolean; auditorReceiptId?: string } = {}): typeof fetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as WireBody;
    const agent = role(body);
    const failure = options.before?.(agent, body);
    if (failure) return failure;
    if (agent === "auditor" && !options.noTool && !body.messages.some(message => message.role === "tool")) {
      return completion(body, { tool_calls: [{ ...(body.stream && { index: 0 }), id: "test-evidence-receipt", type: "function",
        function: { name: "retrieve_architecture_findings", arguments: "{}" } }] }, "tool_calls");
    }
    let result: unknown = { focus: ["F1", "F2"] };
    if (agent !== "auditor") {
      const prompt = JSON.parse(body.messages.filter(message => message.role === "user").at(-1)!.content!) as {
        facts: { id: string; options: string[] }[]; plans?: { id: string }[] };
      result = agent === "strategist" ? { plans: prompt.facts.map(fact => ({ id: fact.id, action: fact.options[0], alternative: fact.options[1],
        impact: "high", risk: "medium", feasibility: "high", tradeoff: "preserve_contract" })) } :
        { reviews: prompt.plans!.map((plan, index) => ({ id: plan.id, decision: options.rejectFirst && index === 0 ? "reject" : "review_ready",
          rationale: options.rejectFirst && index === 0 ? "disproportionate_risk" : "evidence_matches", requiredChecks: ["architecture_rescan"] })) };
    }
    if (options.noTool) return completion(body, { content: JSON.stringify(result) }, "stop");
    const name = body.tool_choice.function.name;
    const args = options.malformed && agent === "strategist" ? { plans: [{ id: "do-not-store-vendor", action: "extract_contract",
      alternative: "leave_unchanged", impact: "high", risk: "low", feasibility: "high", tradeoff: "less_coupling" }] } : result;
    return completion(body, { tool_calls: [{ ...(body.stream && { index: 0 }), id: agent === "auditor" && options.auditorReceiptId !== undefined ? options.auditorReceiptId : `submit-${agent}`, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
  };
}
