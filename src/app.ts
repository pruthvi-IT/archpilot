import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import Fastify, { LogController, type FastifyServerOptions } from "fastify";
import { checkGemini } from "./gemini.js";
import type { AppConfig } from "./config.js";
import { localClient, registerArchitectureRoutes } from "./architecture/routes.js";
import type { scanArchitecture } from "./architecture/service.js";
import type { EngineDependencies } from "./orchestration/engine.js";
import { registerWorkflowRoutes, type WorkflowAccess } from "./orchestration/routes.js";
import { WorkflowRequestError } from "./orchestration/workflow-error.js";
import type { readSonarBaseline, SonarEvidence } from "./sonar.js";

type GeminiState =
  | { status: "not_configured" | "checking" | "failed"; model: string }
  | { status: "verified"; model: string; traceId: string; checkedAt: string };

type AppDependencies = {
  geminiCheck?: typeof checkGemini;
  architectureScan?: typeof scanArchitecture;
  workflow?: Partial<EngineDependencies>;
  sonarBaseline?: typeof readSonarBaseline;
  loggerInstance?: FastifyServerOptions["loggerInstance"];
};

export function buildApp(config: AppConfig, dependencies: AppDependencies = {}) {
  const app = Fastify({
    ...(dependencies.loggerInstance ? { loggerInstance: dependencies.loggerInstance } :
      { logger: { level: config.logLevel } }),
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    bodyLimit: 4096
  });
  const controller = new AbortController();
  const model = config.gemini.model;
  let gemini: GeminiState = { status: config.gemini.apiKey ? "checking" : "not_configured", model };
  let probe: Promise<void> | undefined;
  let workflows: WorkflowAccess = { status: "not_configured" };
  const tirion = {
    status: config.tirion.executable || config.tirion.dockerExecutable ? "unverified" : "disabled",
    repositoryWrites: "blocked",
    isolation: "not_verified"
  } as const;

  const canRun = Boolean(config.workflow.aliases.size && config.gemini.apiKey);
  async function openWorkflows(readOnly: boolean) {
    const { ArchitectureWorkflows } = await import("./orchestration/service.js");
    const service = new ArchitectureWorkflows(config, { ...(dependencies.architectureScan && { scan: dependencies.architectureScan }),
      ...dependencies.workflow }, () => app.log.error({ code: "WORKFLOW_STORAGE_ERROR" }, "workflow worker stopped"), readOnly);
    workflows = { status: "available", service };
    if (!readOnly) service.resumePending();
  }
  app.addHook("onReady", async () => {
    if (canRun) await openWorkflows(false);
    else {
      try {
        if (statSync(join(config.workflow.root, "workflow.sqlite"), { throwIfNoEntry: false })) await openWorkflows(true);
      } catch {
        workflows = { status: "storage_unavailable" };
        app.log.warn({ code: "WORKFLOW_STORAGE_UNAVAILABLE" }, "read-only workflow storage unavailable");
      }
    }
    if (!config.gemini.apiKey) return;
    probe = (async () => {
      try {
        const result = await (dependencies.geminiCheck ?? checkGemini)({
          OMEGA_MODEL: model, GEMINI_API_KEY: config.gemini.apiKey
        }, undefined, controller.signal);
        gemini = { status: "verified", model, traceId: result.traceId, checkedAt: new Date().toISOString() };
        app.log.info({ integration: "gemini", status: gemini.status, traceId: result.traceId }, "integration check finished");
      } catch {
        gemini = { status: "failed", model };
        if (!controller.signal.aborted) app.log.warn({ integration: "gemini", status: gemini.status }, "integration check failed");
      }
    })();
  });
  app.addHook("onClose", async () => {
    controller.abort();
    await Promise.all([probe, workflows.status === "available" ? workflows.service.close() : undefined]);
  });
  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id).header("cache-control", "no-store");
  });
  app.addHook("onResponse", async (request, reply) => {
    request.log.info({ method: request.method, statusCode: reply.statusCode, elapsedMs: reply.elapsedTime }, "request completed");
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send(problem(request.id, "NOT_FOUND", "Route not found."));
  });
  app.setErrorHandler((error, request, reply) => {
    const status = error instanceof Error && "statusCode" in error ? error.statusCode : undefined;
    if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 500) {
      return reply.code(status).send(problem(request.id, "INVALID_REQUEST", "Request rejected."));
    }
    request.log.error({ statusCode: 500 }, "request failed");
    return reply.code(500).send(problem(request.id, "INTERNAL_ERROR", "Internal server error."));
  });

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async (request, reply) => {
    if (gemini.status === "verified") return { status: "ready" };
    return reply.code(503).send(problem(request.id, "NOT_READY", "Gemini startup verification has not succeeded."));
  });
  const protectedRoots = [...config.architecture.sources.values()].flatMap(source => source.kind === "local" ? [source.path] : []);
  app.get("/repositories", { onRequest: localClient }, async () => ({
    repositories: [...config.architecture.sources].map(([alias, source]) => ({ alias, kind: source.kind }))
  }));
  for (const report of [false, true]) {
    app.get(report ? "/shifts/latest/report" : "/shifts/latest", { onRequest: localClient }, async (request, reply) => {
      const key = report ? "report" : "shift";
      try {
        if (!statSync(join(config.workflow.root, "shifts.sqlite"), { throwIfNoEntry: false })) return { [key]: null };
        const { verifyRoot } = await import("./orchestration/store.js");
        const { readLatestShift } = await import("./orchestration/shift.js");
        verifyRoot(config.workflow.root, protectedRoots);
        return { [key]: readLatestShift(config.workflow.root, report, config.architecture.sources) };
      } catch {
        return reply.code(503).send(problem(request.id, "SHIFT_STORAGE_UNAVAILABLE", "Read-only shift storage is unavailable."));
      }
    });
  }
  app.get("/integrations", { onRequest: localClient }, async () => {
    const targets = [...config.sonar.targets].filter(([alias]) => config.architecture.sources.has(alias)).map(([alias, binding]) => {
      let evidence: SonarEvidence | undefined;
      let unavailable = workflows.status === "storage_unavailable";
      if (workflows.status === "available") {
        try { evidence = workflows.service.latestSonarEvidence(alias); }
        catch (error) {
          if (!(error instanceof WorkflowRequestError) || error.code !== "WORKFLOW_STORAGE_UNAVAILABLE") throw error;
          unavailable = true;
        }
      }
      const reachable = evidence?.status === "matched" || (evidence?.status === "unavailable" &&
        ["REVISION_MISMATCH", "ANALYSIS_CHANGED", "AUTH_FAILED", "RATE_LIMITED"].includes(evidence.reason));
      const analyzed = evidence?.status === "matched" || (evidence?.status === "unavailable" &&
        ["REVISION_MISMATCH", "ANALYSIS_CHANGED"].includes(evidence.reason));
      return { alias, ...binding, reachable: reachable ? true : null, analyzed: analyzed ? true : null,
        status: evidence?.status === "matched" ? (evidence.gate === "OK" ? "passing" : evidence.gate === "ERROR" ? "failed" : "analyzed") :
          unavailable || evidence || !config.sonar.token ? "unavailable" : "configured",
        evidenceSource: evidence ? "persisted_workflow" : null, observedAt: evidence?.observedAt,
        requestedRevision: evidence?.requestedRevision, gate: evidence?.status === "matched" ? evidence.gate : undefined,
        reason: unavailable ? "WORKFLOW_STORAGE_UNAVAILABLE" : evidence?.status === "unavailable" ? evidence.reason : undefined,
        candidateVerified: false };
    });
    return { gemini, tirion, sonar: { status: targets.length ? "configured" : "not_configured", targets } };
  });
  registerArchitectureRoutes(app, config.architecture, dependencies.architectureScan, config.sonar, dependencies.sonarBaseline, controller.signal);
  registerWorkflowRoutes(app, () => workflows);
  return app;
}

function problem(requestId: string, code: string, message: string) {
  return { error: { code, message, requestId } };
}
