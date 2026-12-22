import { createProviderFromModel, OmegaRuntime, ProviderRegistry, ToolRegistry, type AgentSpec, type JsonObject, type JsonValue, type ModelRequest } from "@future-agi/omega-core";
import { AgentWorkflowRunner, type AgentWorkflow, type AgentWorkflowStreamEvent } from "@future-agi/omega-core/workflow";
import { tool } from "@future-agi/omega-sdk";
import type { ApprovedSource } from "../architecture/snapshot.js";
import type { Policy } from "../architecture/policy.js";
import type { scanArchitecture } from "../architecture/service.js";
import { auditHandoff, checks, guardianHandoff, handoffSchema, handoffStages, InvalidHandoff, planningOptions, snapshotEvidence,
  strategyHandoff, type Stage } from "./contracts.js";
import type { Failure, Job, ModelAttempt, RunStore } from "./store.js";
import type { Refactoring } from "./refactoring.js";
import { readSonar, sonarProjection } from "../sonar.js";

export const workflowId = "archpilot-architecture-review-v1";
const scanTool = "scan_approved_architecture";
const evidenceTool = "retrieve_architecture_findings";
const refactoringTool = "run_approved_synthetic_refactoring";
const submitTool = { auditor: "submit_architecture_audit", strategist: "submit_refactoring_strategy", guardian: "submit_verification_review" } as const;
const endpoint = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const timestamp = () => new Date().toISOString();
const emptyInput = { type: "object", properties: {}, additionalProperties: false };

function agents(model: string): AgentSpec[] {
  const guard = "Use only supplied evidence. Never infer AI authorship or assume tests ran. If supplied, use sonarBaseline to inform maintenance priorities and verification risk, never as candidate verification or evidence of a specific architecture finding. Missing Sonar evidence is not a passing gate. Respond through the designated handoff tool, not prose.";
  return [
    { id: "auditor", name: "Architecture Auditor", model, tools: [evidenceTool, submitTool.auditor], toolUseBehavior: { stopAtTools: [submitTool.auditor] }, instructions: `${guard}
Call ${evidenceTool} exactly once with {} before responding. Inspect the actual pinned snapshot's findings. Select distinct supplied F-identifiers for review (typically 4–6, or [] only when there are no findings); these are the id fields such as F1, not AP rule IDs. Include confirmed evidence when available. Prefer severity and confidence and favor independent issues over repeated evidence; advisories are hypotheses. Call ${submitTool.auditor} with {"focus":["F1"]}.` },
    { id: "strategist", name: "Refactoring Strategist", model, tools: [submitTool.strategist], toolUseBehavior: { stopAtTools: [submitTool.strategist] }, instructions: `${guard}
Develop 1–4 focused, distinct plans from the Auditor's supplied facts (none if empty). Compare each action with a different alternative from that fact's options (leave_unchanged is an alternative only). Estimate impact on the architecture, risk of behavior changes and feasibility within a small change. Use low, medium or high for each of impact, risk, feasibility; use tradeoff smallest_scope, preserve_contract, less_coupling, additional_wiring, behavior_risk or needs_local_evidence. Call ${submitTool.strategist} with {"plans":[{"id":"F1","action":"one of that fact's options","alternative":"another option","impact":"high","risk":"medium","feasibility":"high","tradeoff":"preserve_contract"}]}.` },
    { id: "guardian", name: "Verification Guardian", model, tools: [submitTool.guardian], toolUseBehavior: { stopAtTools: [submitTool.guardian] }, instructions: `${guard}
Independently compare each proposed plan and its alternative against the associated structural evidence, architectural impact, implementation risk, and required regression checks. Return exactly one review per proposed plan. Use review_ready only for evidence-backed proposals suitable for human review, never for advisories or incomplete evidence; use reject for weak/risky actions and defer when further evidence is needed. Allowed rationale codes: evidence_matches, insufficient_evidence, disproportionate_risk, alternative_preferred, advisory_needs_review. Checks must be from ${checks.join(", ")}. Call ${submitTool.guardian} with {"reviews":[{"id":"F1","decision":"review_ready","rationale":"evidence_matches","requiredChecks":["architecture_rescan","package_tests"]}]}.` }
  ].map(agent => ({ ...agent, memory: { enabled: false, scopes: [] }, outputTruncation: 9000,
    guardrails: [{ id: "no-secrets", description: "Block credential-like values.", severity: "block", builtin: "secrets" }] }));
}

function workflow(mayRetry: () => boolean, refactoring: boolean): AgentWorkflow {
  const agentNodes = handoffStages.map(id => ({ id, kind: "agent" as const, retryOn: mayRetry,
    config: { agentId: id, timeout: 75_000, retry: { maxAttempts: 2, backoffMs: 300 } } }));
  const nodes: AgentWorkflow["nodes"] = [
    { id: "input", kind: "input" }, { id: "scan", kind: "tool", config: { tool: scanTool, arguments: {}, timeout: 48_000 } },
    ...agentNodes.slice(0, 2),
    ...(refactoring ? [{ id: "tirion", kind: "tool" as const, config: { tool: refactoringTool, arguments: {}, timeout: 145_000 } }] : []),
    agentNodes[2], { id: "final", kind: "output" }
  ];
  return { id: workflowId, name: "ArchPilot architecture review", entryNodeIds: ["input"], outputNodeId: "final", nodes,
    edges: nodes.slice(1).map((node, index) => ({ id: `${nodes[index].id}-${node.id}`, source: nodes[index].id, target: node.id, kind: "next" })) };
}

function httpFailure(status: number): Failure {
  if (status === 429) return "PROVIDER_QUOTA";
  if (status === 401 || status === 403) return "PROVIDER_AUTH";
  if (status >= 500) return "PROVIDER_UPSTREAM";
  return "PROVIDER_REJECTED";
}
function safeId(input: unknown) { return typeof input === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(input) ? input : undefined; }
function stageOf(node: string | undefined): Stage | undefined { return handoffStages.find(stage => stage === node); }
function toolReceipts(output: unknown, expected: string[]) {
  if (!output || typeof output !== "object" || !("toolResults" in output) || !Array.isArray(output.toolResults)) {
    return { issue: "receipt_list_missing" } as const;
  }
  if (output.toolResults.length !== expected.length) return { issue: "receipt_count" } as const;
  const results: { id: string; content: unknown }[] = [];
  for (const [index, receipt] of output.toolResults.entries()) {
    if (!receipt || typeof receipt !== "object" || receipt.name !== expected[index]) return { issue: "receipt_order" } as const;
    if (receipt.ok !== true) return { issue: "receipt_rejected" } as const;
    const id = safeId(receipt.id);
    if (!id) return { issue: "receipt_id" } as const;
    results.push({ id, content: receipt.content });
  }
  return { results } as const;
}

export type EngineDependencies = { scan: typeof scanArchitecture; request: typeof fetch;
  checkpoint?: (job: Job) => void; refactoring?: Refactoring; sonar?: typeof readSonar };
export async function executeWorkflow(store: RunStore, job: Job, options: {
  source: ApprovedSource; policy: Policy; gitExecutable?: string; apiKey: string; shutdown: AbortSignal; signal: AbortSignal; sonarToken?: string;
}, deps: EngineDependencies): Promise<Failure | undefined> {
  const { signal, shutdown } = options;
  let stage: string = "input";
  let failure: Failure | undefined;
  let called = false;
  let evidence = store.evidence(job);
  const handoffs = await store.handoffs(job);
  const pendingMemory: Partial<Record<Stage, string>> = {};
  const format = { input: "Review the operator-approved pinned snapshot. You cannot change files or run checks.", sessionId: job.id, signal };
  const fail = (code: Failure): never => { failure = code; throw new Error(code); };
  const tools = new ToolRegistry({ validateInput: true });
  tools.register(tool({ name: scanTool, description: "Run existing read-only architecture analysis on the server-pinned commit.",
    inputSchema: emptyInput, annotations: { readOnly: true }, async execute(_input, context) {
      try {
        if (!evidence) {
          const scan = await deps.scan(job.repository, options.source, job.commit,
            { gitExecutable: options.gitExecutable, policy: options.policy, signal: context.signal ?? signal });
          signal.throwIfAborted();
          if (scan.repository.commit !== job.commit || scan.intelligence.health.policyId !== job.policyId ||
              scan.intelligence.findings.some(finding => finding.commit !== job.commit)) return fail("SCAN_FAILED");
          evidence = store.evidence(job, snapshotEvidence(scan));
        }
        if (!evidence) return fail("SCAN_FAILED");
        if (job.sonarBinding && !job.sonarEvidence) {
          job.sonarEvidence = await (deps.sonar ?? readSonar)(job.sonarBinding, job.commit, options.sonarToken, context.signal ?? signal);
          store.record(job, { event: `sonar.${job.sonarEvidence.status}`, node: "scan" });
        }
        return { task: "Retrieve this pinned snapshot's evidence with the tool before selecting finding IDs.", ...evidence.projection,
          ...(job.sonarEvidence && { sonarBaseline: sonarProjection(job.sonarEvidence)! }) };
      } catch { return fail(signal.aborted ? "DEADLINE" : "SCAN_FAILED"); }
    } }));
  tools.register(tool({ name: evidenceTool, description: "Read the approved numeric and categorical architecture facts for this pinned snapshot. No repository text.",
    inputSchema: emptyInput, annotations: { readOnly: true }, execute() {
      if (stage !== "auditor" || called || !evidence) return fail("NO_TOOL_RECEIPT");
      called = true;
      return { ...evidence.projection, ...(job.sonarEvidence && { sonarBaseline: sonarProjection(job.sonarEvidence)! }) };
    } }));

  function strategistProjection() {
    const projection = evidence!.projection;
    const plans = handoffs.strategist!.plans;
    return { incomplete: projection.incomplete, facts: projection.facts.filter(fact => plans.some(plan => plan.id === fact.id)), plans,
      ...(job.sonarEvidence && { sonarBaseline: sonarProjection(job.sonarEvidence)! }) };
  }
  if (job.refactoringApproved) tools.register(tool({ name: refactoringTool,
    description: "Run the Strategist's approved synthetic coding proposal in a tool-free worker. No target writes.",
    inputSchema: emptyInput, async execute(_input, context) {
      if (stage !== "tirion" || !deps.refactoring || !evidence || !handoffs.strategist) return fail("APPROVAL_CHANGED");
      if (job.proposal?.status === "running") {
        // The previous process could have completed a provider request before it died. Do not replay an unknown dispatch.
        job.proposal = { status: "interrupted" };
      } else if (!job.proposal) {
        job.proposal = { status: "running" };
        store.record(job, { event: "tirion.dispatch_started", node: "tirion" });
        job.proposal = await deps.refactoring.evaluate(evidence, handoffs.strategist, options.policy, context.signal ?? signal);
        signal.throwIfAborted();
      }
      store.record(job, { event: `tirion.${job.proposal.status}`, node: "tirion" });
      // The tool receipt reports dispatch separately; the Guardian gets only the Step 7 projection.
      return { status: job.proposal.status };
    } }));

  for (const step of handoffStages) {
    const schema = handoffSchema(step);
    tools.register(tool({ name: submitTool[step], description: `Submit the structured ${step} handoff; no code is executed.`,
      inputSchema: schema, annotations: { readOnly: true }, execute(input: JsonObject) {
        if (stage !== step || (step === "auditor" && !called)) return fail("NO_TOOL_RECEIPT");
        return Object.fromEntries(Object.keys(schema.properties).map(key => [key, input[key]]));
      } }));
  }

  const provider = createProviderFromModel(job.model, {
    env: { GEMINI_API_KEY: options.apiKey }, oneKey: false, retry: false,
    fetch: async (url, init) => {
      if (String(url) !== endpoint || typeof init?.body !== "string" || init.body.length > 32_768 || !stageOf(stage)) return fail("PROVIDER_REJECTED");
      signal.throwIfAborted();
      if (job.requests.length >= job.requestBudget) return fail("MODEL_BUDGET");
      const attempt: ModelAttempt = { number: job.requests.length + 1, node: stage, at: timestamp() };
      job.requests.push(attempt);
      store.record(job, { event: "provider.requested", node: stage, attempt: attempt.number });
      try {
        const response = await deps.request(url, { ...init, redirect: "error",
          signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
        signal.throwIfAborted();
        attempt.httpStatus = response.status;
        attempt.code = response.ok ? undefined : httpFailure(response.status);
        if (response.ok) return response;
        void response.body?.cancel().catch(() => undefined);
        return new Response(null, { status: response.status });
      } catch {
        attempt.code = signal.aborted || init.signal?.aborted ? "DEADLINE" : "PROVIDER_NETWORK";
        return fail(attempt.code);
      } finally {
        if (!signal.aborted) {
          if (attempt.code) failure = attempt.code;
          attempt.endedAt = timestamp();
          store.record(job, { event: "provider.settled", node: attempt.node, attempt: attempt.number, code: attempt.code });
        }
      }
    }
  });
  function constrained(request: ModelRequest): ModelRequest {
    const step = stageOf(stage) ?? fail("PROVIDER_REJECTED");
    const name = step === "auditor" && !called ? evidenceTool : submitTool[step];
    const tool = request.tools?.find(definition => definition.name === name);
    if (!tool) return fail("PROVIDER_REJECTED");
    const ids = step === "auditor" ? evidence?.projection.facts.map(fact => fact.id) :
      step === "strategist" ? handoffs.auditor?.focus : handoffs.strategist?.plans.map(plan => plan.id);
    return { ...request, tools: [name === evidenceTool ? tool : { ...tool, inputSchema: handoffSchema(step, ids) }],
      toolChoice: { type: "tool", name }, maxOutputTokens: 2048 };
  }
  const providers = new ProviderRegistry().register({ id: provider.id, supports: provider.supports, route: provider.route,
    capabilities: provider.capabilities, honorsMaxOutputTokens: provider.honorsMaxOutputTokens,
    generate: request => provider.generate(constrained(request)),
    ...(provider.stream && { stream: (request: ModelRequest) => provider.stream!(constrained(request)) }) });

  const runtime = new OmegaRuntime({ providers, tools, autoTracing: false, contextCapture: "off", maxTurns: 3,
    modelRetry: false, onTurnLimit: "error", journal: false, trace: { record() { /* Persist only safe events below. */ } } });
  const onEvent = (event: AgentWorkflowStreamEvent) => {
    if (event.kind === "workflow.step.started") {
      stage = event.nodeId ?? "input";
      failure = undefined;
      called = false;
    }
    if (!["workflow.started", "workflow.step.started", "workflow.step.retrying", "workflow.step.finished", "workflow.step.failed"].includes(event.kind)) return;
    store.record(job, { event: event.kind, node: event.nodeId, attempt: event.attempt,
      runId: safeId(event.runtimeRunId ?? event.step?.runtimeRunId ?? event.workflowRunId),
      traceId: safeId(event.runtimeTraceId ?? event.step?.runtimeTraceId ?? event.traceId),
      code: event.kind === "workflow.step.retrying" || event.kind === "workflow.step.failed" ? failure : undefined });
    if (event.kind === "workflow.step.retrying") {
      // Omega restarts the agent with a fresh tool transcript, but does not send
      // another step.started event. Keep receipt state scoped to the attempt.
      called = false;
      failure = undefined;
    }
  };
  const runner = new AgentWorkflowRunner({ runtime, agents: agents(job.model), journal: false, maxSupersteps: 8,
    maxConcurrency: 1, durability: "sync", onEvent,
    onCheckpoint(checkpoint, context) {
      if (shutdown.aborted || (signal.aborted && checkpoint.phase === "failed")) return;
      job.workflowRunId = context.workflowRunId;
      job.workflowTraceId = context.traceId;
      job.checkpoint = checkpoint;
      for (const stage of handoffStages) {
        if (checkpoint.completedNodeIds.includes(stage) && pendingMemory[stage]) job.memory[stage] = pendingMemory[stage];
      }
      store.record(job, { event: `checkpoint.${checkpoint.phase}`, runId: safeId(context.workflowRunId), traceId: safeId(context.traceId) });
      deps.checkpoint?.(job);
    },
    stepHooks: {
      agentRunOptions: () => ({ strictToolAllowlist: true }),
      afterToolNode(context, result) {
        if (context.toolName === refactoringTool && result.ok) store.record(job, {
          event: "tirion.omega_tool_verified", node: "tirion", toolId: safeId(context.callId)
        });
        if (context.toolName === scanTool && result.ok) store.record(job, {
          event: "architecture.tool_verified", node: "scan", toolId: safeId(context.callId)
        });
      },
      async afterNode({ node }, { output }): Promise<{ output: JsonValue } | undefined> {
        if (node.id === "tirion") return { output: strategistProjection() };
        const step = stageOf(node.id);
        if (!step) return;
        try {
          if (!evidence) return fail("SCAN_FAILED");
          const projection = evidence.projection;
          const receiptCheck = toolReceipts(output, step === "auditor" ? [evidenceTool, submitTool[step]] : [submitTool[step]]);
          if (step === "auditor" && !called) return fail("NO_TOOL_RECEIPT");
          if (receiptCheck.issue) {
            store.record(job, { event: `handoff.invalid.${receiptCheck.issue}`, node: step, code: "INVALID_HANDOFF" });
            return fail("INVALID_HANDOFF");
          }
          const receipts = receiptCheck.results;
          const submission = receipts.at(-1)!;
          if (step === "auditor") {
            store.record(job, { event: "auditor.tool_verified", node: step, toolId: receipts[0].id });
            const audit = auditHandoff(submission.content, projection);
            store.record(job, { event: "handoff.tool_verified", node: step, toolId: submission.id });
            pendingMemory.auditor = await store.writeMemory(job, step, audit, signal);
            handoffs.auditor = audit;
            return { output: { incomplete: projection.incomplete, facts: planningOptions(projection.facts.filter(fact => audit.focus.includes(fact.id))),
              ...(job.sonarEvidence && { sonarBaseline: sonarProjection(job.sonarEvidence)! }) } };
          }
          if (step === "strategist" && handoffs.auditor) {
            const strategy = strategyHandoff(submission.content, projection, handoffs.auditor);
            store.record(job, { event: "handoff.tool_verified", node: step, toolId: submission.id });
            pendingMemory.strategist = await store.writeMemory(job, step, strategy, signal);
            handoffs.strategist = strategy;
            return { output: strategistProjection() };
          }
          if (step !== "guardian" || !handoffs.strategist) return fail("INVALID_HANDOFF");
          const guardian = guardianHandoff(submission.content, projection, handoffs.strategist);
          store.record(job, { event: "handoff.tool_verified", node: step, toolId: submission.id });
          pendingMemory.guardian = await store.writeMemory(job, step, guardian, signal);
          return { output: guardian };
        } catch (error) {
          if (error instanceof InvalidHandoff) {
            store.record(job, { event: `handoff.invalid.${error.detail}`, node: step, code: "INVALID_HANDOFF" });
            return fail("INVALID_HANDOFF");
          }
          throw error;
        }
      }
    }
  });
  const graph = workflow(() => (failure === "PROVIDER_UPSTREAM" || failure === "PROVIDER_NETWORK") && job.requests.length < job.requestBudget,
    job.refactoringApproved === true);
  try {
    const result = job.checkpoint ? await runner.resume(graph, format, { checkpoint: job.checkpoint, runId: job.workflowRunId }) : await runner.run(graph, format);
    return result.status === "succeeded" && job.memory.guardian ? undefined : failure ?? (signal.aborted ? "DEADLINE" : "WORKFLOW_FAILED");
  } catch {
    return failure ?? (signal.aborted ? "DEADLINE" : "WORKFLOW_FAILED");
  }
}
