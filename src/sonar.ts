import type { JsonObject } from "@future-agi/omega-core";
import { shaPattern } from "./architecture/snapshot.js";

export const ownSonarProject = "pruthvi-IT_archpilot";
const origin = "https://sonarcloud.io";
const metricKeys = ["code_smells", "sqale_rating", "sqale_index"] as const;
type Metric = typeof metricKeys[number];
export type SonarBinding = { project: string; branch: string; scope: "archpilot" | "target" };
type SonarFailure = "NOT_CONFIGURED" | "AUTH_FAILED" | "RATE_LIMITED" | "UNAVAILABLE" | "MISSING_EVIDENCE" | "REVISION_MISMATCH" | "ANALYSIS_CHANGED";
type Gate = "OK" | "ERROR" | "WARN" | "NONE";
export type SonarEvidence = {
  binding: SonarBinding; requestedRevision: string; observedAt: string; candidateVerified: false;
} & ({ status: "unavailable"; reason: SonarFailure } | { status: "matched"; analysisId: string; analyzedAt: string; analyzedRevision: string;
  gate: Gate; failedConditions: { metric: string; actual?: string; threshold?: string }[];
  metrics: Partial<Record<Metric, number>>; issueTotal: number; issues: { rule: string; severity: string }[]; issuesTruncated: boolean });

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SonarError("MISSING_EVIDENCE");
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new SonarError("MISSING_EVIDENCE");
  return value;
}
const safe = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,180}$/.test(value);
const numeric = (value: unknown): value is string => typeof value === "string" && /^\d{1,12}(?:\.\d{1,6})?$/.test(value);
class SonarError extends Error {
  constructor(readonly code: SonarFailure) { super(code); }
}
export function validSonarBinding(binding: SonarBinding) {
  return safe(binding.project) && /^[A-Za-z0-9_.\/-]{1,128}$/.test(binding.branch) &&
    (binding.scope === "archpilot" ? binding.project === ownSonarProject :
      binding.scope === "target" && binding.project.toLowerCase() !== ownSonarProject.toLowerCase());
}

const validToken = (token: string) => /^[\x21-\x7e]{1,512}$/.test(token);

function sonarClient(binding: SonarBinding, token: string | undefined, signal: AbortSignal, request: typeof fetch) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  async function get(endpoint: string, query: Record<string, string>) {
    const url = new URL(`/api/${endpoint}`, origin);
    url.search = new URLSearchParams(query).toString();
    const response = await request(url, { headers: { ...(token && { Authorization: `Bearer ${token}` }), Accept: "application/json" },
      redirect: "error", signal: deadline });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new SonarError(response.status === 401 || response.status === 403 ? "AUTH_FAILED" : response.status === 429 ? "RATE_LIMITED" :
        response.status === 404 ? "MISSING_EVIDENCE" : "UNAVAILABLE");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if ((bytes += value.length) > 256 * 1024) throw new SonarError("MISSING_EVIDENCE");
        chunks.push(value);
      }
      try { return record(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { throw new SonarError("MISSING_EVIDENCE"); }
    } finally { await reader.cancel().catch(() => undefined); }
  }
  const branch = binding.branch;
  async function latest() {
    const raw = list((await get("project_analyses/search", { project: binding.project, branch, ps: "1" })).analyses)[0];
    const { key, revision, date } = record(raw);
    if (!safe(key) || typeof revision !== "string" || !shaPattern.test(revision) || typeof date !== "string" || !Number.isFinite(Date.parse(date))) {
      throw new SonarError("MISSING_EVIDENCE");
    }
    return { key, revision, date: new Date(date).toISOString() };
  }
  async function gateFor(analysisId: string) {
    const status = record((await get("qualitygates/project_status", { analysisId })).projectStatus);
    const gate = (["OK", "ERROR", "WARN"] as const).find(item => item === status.status);
    if (!gate) throw new SonarError("MISSING_EVIDENCE");
    return { gate, status };
  }
  return { get, latest, gateFor };
}

function checkContext(binding: SonarBinding, requestedRevision: string) {
  const context = { binding, requestedRevision, observedAt: new Date().toISOString(), candidateVerified: false } as const;
  return { context, unavailable: (reason: SonarFailure) => ({ ...context, status: "unavailable" as const, reason }) };
}

// A dashboard scan only needs the public analysis and its pinned quality gate.
// Private projects still require a server-side token; their access errors are not bypassed.
export async function readSonarBaseline(binding: SonarBinding, requestedRevision: string, token: string | undefined,
    signal: AbortSignal, request = globalThis.fetch) {
  const { context, unavailable } = checkContext(binding, requestedRevision);
  if (binding.scope !== "target" || !validSonarBinding(binding) || !shaPattern.test(requestedRevision)) return unavailable("MISSING_EVIDENCE");
  if (token !== undefined && !validToken(token)) return unavailable("NOT_CONFIGURED");
  const { latest, gateFor } = sonarClient(binding, token, signal, request);
  try {
    const analysis = await latest();
    if (analysis.revision !== requestedRevision) return unavailable("REVISION_MISMATCH");
    const { gate } = await gateFor(analysis.key);
    return { ...context, status: "matched" as const, analysisId: analysis.key, analyzedAt: analysis.date, analyzedRevision: analysis.revision, gate };
  } catch (error) {
    signal.throwIfAborted();
    return unavailable(error instanceof SonarError ? error.code : "UNAVAILABLE");
  }
}

export async function readSonar(binding: SonarBinding, requestedRevision: string, token: string | undefined,
    signal: AbortSignal, request = globalThis.fetch): Promise<SonarEvidence> {
  const { context, unavailable } = checkContext(binding, requestedRevision);
  if (!validSonarBinding(binding) || !shaPattern.test(requestedRevision)) return unavailable("MISSING_EVIDENCE");
  if (!token || !validToken(token)) return unavailable("NOT_CONFIGURED");
  const { get, latest, gateFor } = sonarClient(binding, token, signal, request);
  const branch = binding.branch;
  try {
    const analysis = await latest();
    if (analysis.revision !== requestedRevision) return unavailable("REVISION_MISMATCH");
    const { status: projectStatus, gate } = await gateFor(analysis.key);
    const metricsResponse = await get("measures/component", { component: binding.project, branch, metricKeys: metricKeys.join(",") });
    const issueResponse = await get("issues/search", { componentKeys: binding.project, branch, resolved: "false", types: "CODE_SMELL", ps: "20" });
    // Branch-only APIs have no historical-commit selector. Never use them across an analysis change.
    const after = await latest();
    if (after.key !== analysis.key || after.revision !== analysis.revision) return unavailable("ANALYSIS_CHANGED");
    const component = record(metricsResponse.component);
    const issueTotal = record(issueResponse.paging).total;
    if (component.key !== binding.project || typeof issueTotal !== "number" || !Number.isSafeInteger(issueTotal) || issueTotal < 0) {
      return unavailable("MISSING_EVIDENCE");
    }
    const metrics: Partial<Record<Metric, number>> = {};
    for (const raw of list(component.measures)) {
      const { metric, value } = record(raw);
      const name = metricKeys.find(key => key === metric);
      if (name && numeric(value)) metrics[name] = Number(value);
    }
    if (Object.keys(metrics).length === 0) return unavailable("MISSING_EVIDENCE");
    const failedConditions = list(projectStatus.conditions).slice(0, 40).map(record).flatMap(({ status, metricKey, actualValue, errorThreshold }) =>
      status === "ERROR" && safe(metricKey) ? [{ metric: metricKey, actual: numeric(actualValue) ? actualValue : undefined,
        threshold: numeric(errorThreshold) ? errorThreshold : undefined }] : []);
    const issues = list(issueResponse.issues).slice(0, 20).map(record).flatMap(({ project, rule, severity }) =>
      project === binding.project && safe(rule) && typeof severity === "string" && /^(?:BLOCKER|CRITICAL|MAJOR|MINOR|INFO)$/.test(severity) ? [{ rule, severity }] : []);
    return { ...context, status: "matched", analysisId: analysis.key, analyzedAt: analysis.date, analyzedRevision: analysis.revision, gate, failedConditions,
      metrics, issueTotal, issues, issuesTruncated: issueTotal > issues.length };
  } catch (error) {
    signal.throwIfAborted();
    return unavailable(error instanceof SonarError ? error.code : "UNAVAILABLE");
  }
}

export function sonarProjection(evidence?: SonarEvidence): JsonObject | undefined {
  if (!evidence || evidence.binding.scope !== "target") return undefined;
  if (evidence.status !== "matched") return { status: evidence.status, reason: evidence.reason, candidateVerified: false };
  const severity = evidence.issues.reduce<Record<string, number>>((counts, issue) => {
    counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
    return counts;
  }, {});
  return { status: evidence.status, gate: evidence.gate, metrics: evidence.metrics, issueTotal: evidence.issueTotal,
    severity, candidateVerified: false };
}
