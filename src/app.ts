import { randomUUID } from "node:crypto";
import Fastify, { LogController, type FastifyServerOptions } from "fastify";
import { checkGemini } from "./gemini.js";
import type { AppConfig } from "./config.js";
import { registerArchitectureRoutes } from "./architecture/routes.js";
import type { scanArchitecture } from "./architecture/service.js";
import type { EngineDependencies } from "./orchestration/engine.js";
import { registerWorkflowRoutes } from "./orchestration/routes.js";
import type { ArchitectureWorkflows } from "./orchestration/service.js";

type GeminiState =
  | { status: "not_configured" | "checking" | "failed"; model: string }
  | { status: "verified"; model: string; traceId: string; checkedAt: string };

type AppDependencies = {
  geminiCheck?: typeof checkGemini;
  architectureScan?: typeof scanArchitecture;
  workflow?: Partial<EngineDependencies>;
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
  let workflows: ArchitectureWorkflows | undefined;
  const tirion = {
    status: config.tirion.executable || config.tirion.dockerExecutable ? "unverified" : "disabled",
    repositoryWrites: "blocked",
    isolation: "not_verified"
  } as const;

  app.addHook("onReady", async () => {
    if (config.workflow.aliases.size && config.gemini.apiKey) {
      const { ArchitectureWorkflows } = await import("./orchestration/service.js");
      workflows = new ArchitectureWorkflows(config, { ...(dependencies.architectureScan && { scan: dependencies.architectureScan }),
        ...dependencies.workflow }, () => app.log.error({ code: "WORKFLOW_STORAGE_ERROR" }, "workflow worker stopped"));
      workflows.resumePending();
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
    await Promise.all([probe, workflows?.close()]);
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
  app.get("/integrations", async () => ({ gemini, tirion }));
  registerArchitectureRoutes(app, config.architecture, dependencies.architectureScan);
  registerWorkflowRoutes(app, () => workflows);
  return app;
}

function problem(requestId: string, code: string, message: string) {
  return { error: { code, message, requestId } };
}
