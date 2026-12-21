import { createHash } from "node:crypto";
import type { Relationship, SourceRange, mapSnapshot } from "./inventory.js";
import type { Policy } from "./policy.js";
import { ruleIds, rules, severities, type Category, type RuleId, type Severity } from "./rules.js";

export type Evidence = { detail: string; observed?: number; threshold?: number; branches?: number; branchThreshold?: number;
  arithmetic?: number; peerPath?: string; peerRange?: SourceRange };
export type Finding = { fingerprint: string; ruleId: RuleId; category: Category; path: string; range: SourceRange;
  severity: Severity; confidence: number; evidence: Evidence; impact: string; recommendation: string;
  relationships: Relationship[]; commit: string };
export type Emit = (rule: RuleId, path: string, range: SourceRange, anchor: string[], evidence: Evidence,
  relationships?: Relationship[], stablePath?: string) => void;
type SeverityCounts = { [K in Severity]: number };
export type SeveritySummary = Record<Category, SeverityCounts>;
const maxFindings = 4000;
export const severityWeights: SeverityCounts = { info: 1, low: 2, medium: 4, high: 8, critical: 16 };
const emptyCounts = (): SeverityCounts => ({ info: 0, low: 0, medium: 0, high: 0, critical: 0 });
export type Coverage = { analyzedFiles: number; outOfScopeFiles: number; excludedFiles: number; unclassifiedFiles: number;
  partialDeclarationFiles: number; conditionalRelationships: number; truncated: boolean };
type Warnings = Awaited<ReturnType<typeof mapSnapshot>>["warnings"];

export function results(commit: string, policy: Policy) {
  const byFingerprint = new Map<string, Finding>();
  let truncated = false;
  const emit: Emit = (ruleId, path, range, anchor, evidence, relationships = [], stablePath = path) => {
    const { enabled, severity, confidence } = policy.settings[ruleId];
    if (!enabled) return;
    const fingerprint = createHash("sha256").update(JSON.stringify(["archpilot-finding-v1", ruleId, stablePath, anchor])).digest("hex");
    if (byFingerprint.has(fingerprint)) return;
    if (byFingerprint.size >= maxFindings) { truncated = true; return; }
    const { category, impact, recommendation } = rules[ruleId];
    byFingerprint.set(fingerprint, { fingerprint, ruleId, category, path, range, severity,
      confidence, evidence, impact, recommendation, relationships, commit });
  };
  function finish(inputs: Coverage, warnings: Warnings) {
    const findings = [...byFingerprint.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
    const summary: SeveritySummary = { confirmed: emptyCounts(), advisory: emptyCounts() };
    for (const finding of findings) summary[finding.category][finding.severity]++;
    const points = severities.reduce((total, severity) => total + summary.confirmed[severity] * severityWeights[severity], 0);
    const coverage = { ...inputs, truncated: inputs.truncated || truncated };
    const disabledRules = ruleIds.filter(id => !policy.settings[id].enabled);
    const reasons = [
      ...(!coverage.analyzedFiles ? ["NO_ANALYZED_FILES"] : []),
      ...(warnings.length ? ["INVENTORY_WARNINGS"] : []),
      ...(coverage.unclassifiedFiles ? ["UNCLASSIFIED_FILES"] : []),
      ...(coverage.partialDeclarationFiles ? ["PARTIAL_DECLARATIONS"] : []),
      ...(coverage.truncated ? ["RESULT_LIMIT"] : []),
      ...(ruleIds.every(id => rules[id].category !== "confirmed" || !policy.settings[id].enabled) ? ["NO_STRUCTURAL_RULES"] : [])
    ];
    const observedScore = coverage.analyzedFiles ? Math.max(0, 100 - Math.round(10 * points / coverage.analyzedFiles)) : null;
    return { findings, summary, health: { status: reasons.length ? "incomplete" as const : "complete" as const,
      score: reasons.length ? null : observedScore, observedScore, formula: "archpilot-health-v1", points, weights: severityWeights,
      coverage, warnings, reasons, disabledRules, policyId: policy.id } };
  }
  return { emit, finish };
}