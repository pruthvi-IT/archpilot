import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { localClient } from "../architecture/routes.js";
import { aliasPattern, shaPattern } from "../architecture/snapshot.js";
import { WorkflowRequestError } from "./workflow-error.js";
import type { ArchitectureWorkflows } from "./service.js";

type Start = { repository: string; commit: string; approveModelEvidence: boolean; approveSyntheticRefactoring?: boolean };
const input = { type: "object", additionalProperties: false, required: ["repository", "commit", "approveModelEvidence"], properties: {
  repository: { type: "string", pattern: aliasPattern.source }, commit: { type: "string", pattern: shaPattern.source },
  approveModelEvidence: { type: "boolean" }, approveSyntheticRefactoring: { type: "boolean" }
} };
const params = { type: "object", additionalProperties: false, required: ["jobId"], properties: {
  jobId: { type: "string", pattern: "^[a-f0-9]{64}$" }
} };

function error(request: FastifyRequest, reply: FastifyReply, status: number, code: string) {
  return reply.code(status).send({ error: { code, message: "Architecture workflow request could not be completed.", requestId: request.id } });
}
export type WorkflowAccess = { status: "not_configured" | "storage_unavailable" } |
  { status: "available"; service: ArchitectureWorkflows };

export function registerWorkflowRoutes(app: FastifyInstance, instance: () => WorkflowAccess) {
  async function run(request: FastifyRequest, reply: FastifyReply, action: (workflows: ArchitectureWorkflows) => unknown,
      history = false) {
    const access = instance();
    if (access.status === "storage_unavailable") return error(request, reply, 503, "WORKFLOW_STORAGE_UNAVAILABLE");
    if (access.status !== "available") return history ? { workflows: [] } : error(request, reply, 503, "WORKFLOW_NOT_CONFIGURED");
    try { return await action(access.service); }
    catch (failure) {
      if (failure instanceof WorkflowRequestError) return error(request, reply, failure.status, failure.code);
      throw failure;
    }
  }
  app.get("/architecture-workflows", { onRequest: localClient }, (request, reply) =>
    run(request, reply, workflows => ({ workflows: workflows.history() }), true));
  app.post<{ Body: Start }>("/architecture-workflows", {
    onRequest: localClient, schema: { body: input }, async preValidation(request, reply) {
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key =>
          !["repository", "commit", "approveModelEvidence", "approveSyntheticRefactoring"].includes(key)) ||
          !Object.hasOwn(body, "repository") || !Object.hasOwn(body, "commit") || !Object.hasOwn(body, "approveModelEvidence") ||
          typeof body.repository !== "string" || typeof body.commit !== "string" || typeof body.approveModelEvidence !== "boolean" ||
          (Object.hasOwn(body, "approveSyntheticRefactoring") && typeof body.approveSyntheticRefactoring !== "boolean")) {
        return error(request, reply, 400, "INVALID_REQUEST");
      }
    }
  }, (request, reply) => run(request, reply, workflows => {
    const { repository, commit, approveModelEvidence, approveSyntheticRefactoring } = request.body;
    const receipt = workflows.start(repository, commit, approveModelEvidence, approveSyntheticRefactoring);
    const alreadyTerminal = ["succeeded", "failed", "incomplete"].includes(receipt.status);
    return reply.code(alreadyTerminal ? 200 : 202).header("location", `/architecture-workflows/${receipt.jobId}`).send(receipt);
  }));

  const queries = { "": "status", "/handoffs": "handoffs", "/report": "report", "/proposals": "proposals" } as const;
  for (const [suffix, query] of Object.entries(queries)) {
    app.get<{ Params: { jobId: string } }>(`/architecture-workflows/:jobId${suffix}`, { onRequest: localClient, schema: { params } },
      (request, reply) => run(request, reply, workflows => workflows[query](request.params.jobId)));
  }
}
