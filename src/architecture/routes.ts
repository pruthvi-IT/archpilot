import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";
import { readSonarBaseline } from "../sonar.js";
import { directiveKinds, layers } from "./dart.js";
import { warningCodes } from "./inventory.js";
import { categories, ruleIds, severities } from "./rules.js";
import { scanArchitecture, type Inventory } from "./service.js";
import { aliasPattern, ScanError, scanErrors, shaPattern, validRevision } from "./snapshot.js";

const str = (maxLength: number, pattern?: string) => ({ type: "string", maxLength, ...(pattern && { pattern }) });
const oneOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const array = (items: object) => ({ type: "array", items });
const object = (properties: Record<string, object>, optional: string[] = []) => ({ type: "object", properties,
  additionalProperties: false, required: Object.keys(properties).filter(key => !optional.includes(key)) });
const count = { type: "integer", minimum: 0 };
const bool = { type: "boolean" };
const path = str(240);
const label = str(80);
const alias = str(40, aliasPattern.source);
const id = str(36, "^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$");
const layer = oneOf(layers);
const repository = object({ alias, kind: oneOf(["github", "local"]), identity: str(160), commit: str(40, shaPattern.source),
  scannedAt: { type: "string", format: "date-time" } });
const inventory = object({ scanId: id, repository, analysis: oneOf(["dart-lexical"]),
  projects: array(object({ name: label, kind: oneOf(["flutter", "dart"]), root: path, declaredPackages: array(label) })),
  features: array(object({ name: label, project: path, files: count, layers: array(layer) })),
  layerDistribution: object(Object.fromEntries(layers.map(name => [name, count]))),
  graph: object({ files: array(object({ path, project: path, layer, feature: label }, ["feature"])),
    edges: array(object({ from: path, to: path, kind: oneOf(directiveKinds) })) }),
  externalPackages: array(object({ name: label, declared: bool, referenced: bool })), unclassifiedFiles: array(path),
  warnings: array(object({ code: oneOf(warningCodes), count })),
  counts: object({ treeEntries: count, files: count, dependencies: count, directives: count, externalPackages: count }) });
const commit = str(40, shaPattern.source);
const digest = str(64, "^[a-f0-9]{64}$");
const range = object({ startLine: { ...count, minimum: 1 }, endLine: { ...count, minimum: 1 } });
const severityCounts = object(Object.fromEntries(severities.map(severity => [severity, count])));
const summary = object({ confirmed: severityCounts, advisory: severityCounts });
const findings = object({ scanId: id, commit, policyId: digest, summary, truncated: bool, findings: array(object({
  fingerprint: digest, ruleId: oneOf(ruleIds), category: oneOf(categories), path, range, severity: oneOf(severities),
  confidence: { type: "number", minimum: 0, maximum: 1 }, commit,
  evidence: object({ detail: str(200), observed: count, threshold: count, branches: count, branchThreshold: count, arithmetic: count,
    peerPath: path, peerRange: range }, ["observed", "threshold", "branches", "branchThreshold", "arithmetic", "peerPath", "peerRange"]),
  impact: str(240), recommendation: str(240), relationships: array(object({ from: path, to: path, range,
    kind: oneOf(directiveKinds), conditional: bool, scope: oneOf(["file", "external", "sdk"]) }))
})) });
const score = { type: ["integer", "null"], minimum: 0, maximum: 100 };
const health = object({ scanId: id, commit, policyId: digest, status: oneOf(["complete", "incomplete"]), score, observedScore: score,
  formula: oneOf(["archpilot-health-v1"]), points: count, weights: severityCounts, summary,
  coverage: object({ analyzedFiles: count, excludedFiles: count, outOfScopeFiles: count, unclassifiedFiles: count,
    partialDeclarationFiles: count, conditionalRelationships: count, truncated: bool }),
  warnings: array(object({ code: oneOf(warningCodes), count })),
  reasons: array(oneOf(["NO_ANALYZED_FILES", "INVENTORY_WARNINGS", "UNCLASSIFIED_FILES", "PARTIAL_DECLARATIONS", "RESULT_LIMIT",
    "NO_STRUCTURAL_RULES"])), disabledRules: array(oneOf(ruleIds)) });
const errorSchema = object({ error: object({ code: str(40), message: str(200), requestId: str(64) }) });

function problem(request: FastifyRequest, reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message, requestId: request.id } });
}

export async function localClient(request: FastifyRequest, reply: FastifyReply) {
  // Disallow browser-origin requests and unexpected Host values (including DNS rebinding).
  if (request.headers.origin !== undefined || !/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(request.headers.host ?? "")) {
    return problem(request, reply, 403, "LOCAL_CLIENT_REQUIRED", "Use a local non-browser client.");
  }
}

type ScanBaseline = {
  project: string; branch: string; requestedRevision: string; observedAt: string; candidateVerified: false;
} & ({ status: "matched"; analyzedRevision: string; analyzedAt: string; analysisId: string; gate: string } |
  { status: "unavailable"; reason: string });
const baseline = object({ project: str(180), branch: str(128), requestedRevision: commit, observedAt: str(32),
  candidateVerified: { const: false }, status: oneOf(["matched", "unavailable"]), analyzedRevision: commit,
  analyzedAt: str(32), analysisId: str(180), gate: oneOf(["OK", "ERROR", "WARN"]), reason: str(32) },
  ["analyzedRevision", "analyzedAt", "analysisId", "gate", "reason"]);

export function registerArchitectureRoutes(app: FastifyInstance, config: AppConfig["architecture"], scan = scanArchitecture,
    sonar?: AppConfig["sonar"], sonarRead = readSonarBaseline, signal = new AbortController().signal) {
  const retained = new Map<string, Inventory & { sonarBaseline?: ScanBaseline }>();
  let scanning = false;
  app.post<{ Body: { repository: string; revision: string } }>("/repository-scans", {
    onRequest: localClient,
    async preValidation(request, reply) {
      // Reject extra values before Fastify's default validator can strip or coerce them.
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 2 ||
          typeof body.repository !== "string" || typeof body.revision !== "string" ||
          !Object.hasOwn(body, "repository") || !Object.hasOwn(body, "revision")) {
        return problem(request, reply, 400, "INVALID_REQUEST", "Request rejected.");
      }
    },
    schema: { body: object({ repository: alias, revision: str(128) }),
      response: { 201: object({ scanId: id, repository }), default: errorSchema } }
  }, async (request, reply) => {
    const { repository: approvedAlias, revision } = request.body;
    const source = config.sources.get(approvedAlias);
    if (!source) return problem(request, reply, 404, "REPOSITORY_NOT_APPROVED", "Repository alias is not approved.");
    if (!validRevision(revision)) return problem(request, reply, 400, "INVALID_REVISION", scanErrors.INVALID_REVISION[1]);
    if (scanning) return problem(request, reply, 409, "SCAN_BUSY", "A repository scan is already running.");
    scanning = true;
    try {
      const result = await scan(approvedAlias, source, revision, { gitExecutable: config.gitExecutable, policy: config.policies.get(approvedAlias) });
      const scanId = randomUUID();
      const binding = sonar?.targets.get(approvedAlias);
      let sonarBaseline: ScanBaseline | undefined;
      if (binding && (sonar?.token || source.kind === "github")) {
        const revision = result.repository.commit;
        const evidence = await sonarRead(binding, revision, sonar?.token, signal);
        const shared = { project: binding.project, branch: binding.branch, requestedRevision: revision,
          observedAt: evidence.observedAt, candidateVerified: false } as const;
        sonarBaseline = evidence.status === "matched" && evidence.analyzedRevision === revision
          ? { ...shared, status: "matched", analyzedRevision: evidence.analyzedRevision, analyzedAt: evidence.analyzedAt,
              analysisId: evidence.analysisId, gate: evidence.gate }
          : { ...shared, status: "unavailable", reason: evidence.status === "unavailable" ? evidence.reason : "MISSING_EVIDENCE" };
      }
      if (retained.size >= 8) retained.delete(retained.keys().next().value!);
      retained.set(scanId, { ...result, sonarBaseline });
      return reply.code(201).header("location", `/repository-scans/${scanId}`).send({ scanId, repository: result.repository });
    } catch (error) {
      if (!(error instanceof ScanError)) throw error;
      const [status, message] = scanErrors[error.code];
      return problem(request, reply, status, error.code, message);
    } finally { scanning = false; }
  });
  app.get<{ Params: { scanId: string } }>("/repository-scans/:scanId", {
    onRequest: localClient,
    schema: { params: object({ scanId: id }), response: { 200: object({ ...inventory.properties, sonarBaseline: baseline }, ["sonarBaseline"]), default: errorSchema } }
  }, async (request, reply) => {
    const scanId = request.params.scanId;
    const result = retained.get(scanId);
    if (!result) return problem(request, reply, 404, "SCAN_NOT_FOUND", "Architecture inventory not found.");
    const { intelligence: _intelligence, ...inventoryResult } = result;
    return { scanId, ...inventoryResult };
  });
  app.get<{ Params: { scanId: string } }>("/repository-scans/:scanId/findings", {
    onRequest: localClient,
    schema: { params: object({ scanId: id }), response: { 200: findings, default: errorSchema } }
  }, async (request, reply) => {
    const { scanId } = request.params;
    const result = retained.get(scanId);
    if (!result) return problem(request, reply, 404, "SCAN_NOT_FOUND", "Architecture findings not found.");
    const { findings, summary, health } = result.intelligence;
    return { scanId, commit: result.repository.commit, policyId: health.policyId, summary, findings, truncated: health.coverage.truncated };
  });
  app.get<{ Params: { scanId: string } }>("/repository-scans/:scanId/health", {
    onRequest: localClient,
    schema: { params: object({ scanId: id }), response: { 200: health, default: errorSchema } }
  }, async (request, reply) => {
    const { scanId } = request.params;
    const result = retained.get(scanId);
    if (!result) return problem(request, reply, 404, "SCAN_NOT_FOUND", "Architecture health not found.");
    return { scanId, commit: result.repository.commit, ...result.intelligence.health, summary: result.intelligence.summary };
  });
}
