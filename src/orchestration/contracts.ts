import type { JsonObject } from "@future-agi/omega-core";
import { rules, severities, type RuleId } from "../architecture/rules.js";
import type { Inventory } from "../architecture/service.js";

export const handoffStages = ["auditor", "strategist", "guardian"] as const;
export type Stage = typeof handoffStages[number];
export const checks = ["architecture_rescan", "dart_static_analysis", "package_tests", "dependency_contracts", "widget_behavior",
  "repository_behavior", "boundary_review", "source_equivalence_review"] as const;
const ratings = ["low", "medium", "high"] as const;
const tradeoffs = ["smallest_scope", "preserve_contract", "less_coupling", "additional_wiring", "behavior_risk", "needs_local_evidence"] as const;
const dispositions = ["review_ready", "reject", "defer"] as const;
const rationales = ["evidence_matches", "insufficient_evidence", "disproportionate_risk", "alternative_preferred", "advisory_needs_review"] as const;
const choices = {
  AP001: ["depend_on_contract", "move_wiring"], AP002: ["invoke_domain_entry", "move_wiring"], AP003: ["extract_contract", "reverse_dependency"],
  AP004: ["extract_contract", "reverse_dependency"], AP005: ["use_feature_api", "review_policy_exception"], AP006: ["move_wiring", "depend_on_contract"],
  AP007: ["split_responsibility", "depend_on_contract"], AP008: ["split_responsibility", "review_size_threshold"],
  AP009: ["split_operation", "review_size_threshold"], AP010: ["split_widget", "move_coordination"], AP011: ["invoke_domain_entry", "move_wiring"],
  AP101: ["review_equivalence", "keep_separate"], AP102: ["review_business_logic", "keep_ui_logic"], AP103: ["review_callers", "keep_boundary"],
  AP104: ["review_widget_complexity", "split_widget"]
} as const satisfies Record<RuleId, readonly string[]>;
export const objectives: Record<Action, string> = {
  depend_on_contract: "Replace the cited dependency with an allowed contract; preserve its behavior.",
  move_wiring: "Move the cited implementation wiring outside the restricted layer to an approved composition point.",
  invoke_domain_entry: "Route the cited presentation dependency through an approved domain entry point.",
  extract_contract: "Extract the minimum shared contract needed to break the cited cycle.",
  reverse_dependency: "Reverse one cited dependency so the cycle has one consistent direction.",
  use_feature_api: "Replace the direct feature dependency with an approved feature API.",
  review_policy_exception: "Review a narrow documented policy exception; do not silently suppress the finding.",
  split_responsibility: "Separate one cohesive responsibility while preserving existing callers.",
  review_size_threshold: "Review the measured span against the project's intent before proposing a policy change.",
  split_operation: "Extract named operations with focused behavior tests.",
  split_widget: "Extract a focused widget while preserving its public behavior.",
  move_coordination: "Move coordination out of the widget while preserving state and rendering behavior.",
  review_equivalence: "Verify both cited bodies implement the same behavior before proposing extraction.",
  keep_separate: "Keep separate implementations if their semantics or ownership differ.",
  review_business_logic: "Distinguish rendering/state code from domain decisions before proposing extraction.",
  keep_ui_logic: "Keep the logic local if it belongs to rendering, animation or UI state.",
  review_callers: "Review consumers and test seams before proposing removal of the forwarding layer.",
  keep_boundary: "Retain the forwarding boundary if it supports substitution or migration.",
  review_widget_complexity: "Review build branches and extract only cohesive UI responsibilities.",
  leave_unchanged: "Leave the code unchanged until a local reviewer resolves the tradeoff."
};
export type Action = typeof choices[RuleId][number] | "leave_unchanged";
type Rating = typeof ratings[number];
type Finding = Inventory["intelligence"]["findings"][number];
type PrivateFinding = Pick<Finding, "fingerprint" | "ruleId" | "category" | "severity" | "confidence" | "path" | "range"> & { peerPath?: string };
export type Fact = Pick<Finding, "ruleId" | "category" | "severity" | "confidence"> & { id: string; relationships: number;
  conditional: boolean; impact: string; observed?: number; threshold?: number };
export type Projection = { incomplete: boolean; totalFindings: number; facts: Fact[] };
export type Evidence = { commit: string; policyId: string; status: "complete" | "incomplete"; reasons: string[];
  findings: PrivateFinding[]; projection: Projection; candidates: Record<string, string> };
export type Audit = { focus: string[] };
export type Plan = { id: string; action: Action; alternative: Action; impact: Rating; risk: Rating; feasibility: Rating;
  tradeoff: typeof tradeoffs[number]; priority: number };
export type Strategy = { plans: Plan[] };
export type Review = { id: string; decision: typeof dispositions[number]; rationale: typeof rationales[number]; requiredChecks: typeof checks[number][] };
export type Guardian = { reviews: Review[] };
export type Handoffs = { auditor: Audit; strategist: Strategy; guardian: Guardian };

function compare(a: PrivateFinding, b: PrivateFinding) {
  return severities.indexOf(b.severity) - severities.indexOf(a.severity) || b.confidence - a.confidence || a.fingerprint.localeCompare(b.fingerprint);
}
export function snapshotEvidence(inventory: Inventory): Evidence {
  const { findings, health } = inventory.intelligence;
  const byFingerprint = new Map(findings.map(finding => [finding.fingerprint, finding]));
  const compact = findings.map(({ fingerprint, ruleId, category, severity, confidence, path, range, evidence }) =>
    ({ fingerprint, ruleId, category, severity, confidence, path, range, ...(evidence.peerPath && { peerPath: evidence.peerPath }) }));
  const candidates: Record<string, string> = {};
  const facts: Fact[] = [];
  for (const [category, limit] of [["confirmed", 8], ["advisory", 4]] as const) {
    const sorted = compact.filter(finding => finding.category === category).sort(compare);
    const distinct = [...new Map([...sorted].reverse().map(finding => [finding.ruleId, finding])).values()].sort(compare);
    const preferred = new Set(distinct.map(finding => finding.fingerprint));
    for (const item of [...distinct, ...sorted.filter(finding => !preferred.has(finding.fingerprint))].slice(0, limit)) {
      const id = `F${facts.length + 1}`;
      const finding = byFingerprint.get(item.fingerprint)!;
      const { observed, threshold } = finding.evidence;
      candidates[id] = item.fingerprint;
      facts.push({ id, ruleId: item.ruleId, category, severity: item.severity, confidence: item.confidence,
        impact: rules[item.ruleId].impact, relationships: finding.relationships.length, conditional: finding.relationships.some(edge => edge.conditional),
        ...(observed !== undefined && { observed }), ...(threshold !== undefined && { threshold }) });
    }
  }
  return { commit: inventory.repository.commit, policyId: health.policyId, status: health.status, reasons: health.reasons,
    findings: compact, candidates, projection: { totalFindings: findings.length, incomplete: health.status === "incomplete", facts } };
}

export class InvalidHandoff extends Error {
  constructor(readonly detail: "shape" | "reference" | "cardinality" | "duplicate" | "alternative" = "shape") { super("INVALID_HANDOFF"); }
}
function object(value: unknown, fields: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== fields.length ||
      !fields.every(field => Object.hasOwn(value, field))) throw new InvalidHandoff();
  return value as Record<string, unknown>;
}
function one<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw new InvalidHandoff("reference");
  return value as T;
}
function list<T>(value: unknown, min: number, max: number, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new InvalidHandoff();
  if (value.length < min || value.length > max) throw new InvalidHandoff("cardinality");
  return value.map(read);
}
function unique<T>(items: T[]): T[] {
  if (new Set(items).size !== items.length) throw new InvalidHandoff("duplicate");
  return items;
}

const text = { type: "string" };
const arrayOf = (items: JsonObject) => ({ type: "array", items });
const enumOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });
const schema = (properties: Record<string, JsonObject>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const actions = [...new Set(Object.values(choices).flat()), "leave_unchanged"];
export function handoffSchema(stage: Stage, ids?: string[]) {
  const id = ids?.length ? enumOf(ids) : text;
  const bounded = (items: JsonObject, max: number, min = ids?.length ? 1 : 0) => ({ ...arrayOf(items),
    ...(ids && { minItems: min, maxItems: Math.min(max, ids.length) }) });
  if (stage === "auditor") return schema({ focus: bounded({ ...id, description: "Existing F-identifiers from the audited snapshot, not AP rule IDs." }, 12) });
  if (stage === "strategist") return schema({ plans: bounded(schema({ id, action: enumOf(actions), alternative: enumOf(actions), impact: enumOf(ratings),
    risk: enumOf(ratings), feasibility: enumOf(ratings), tradeoff: enumOf(tradeoffs) }), 4) });
  return schema({ reviews: bounded(schema({ id, decision: enumOf(dispositions), rationale: enumOf(rationales),
    requiredChecks: arrayOf(enumOf(checks)) }), 4, ids?.length ?? 0) });
}

export function auditHandoff(value: unknown, evidence: Projection): Audit {
  const { focus } = object(value, ["focus"]);
  const ids = evidence.facts.map(fact => fact.id);
  const selected = unique(list(focus, ids.length ? 1 : 0, ids.length, id => one(id, ids)));
  // Keep at least one confirmed option visible even if the Auditor chose only advisory leads.
  const confirmed = evidence.facts.find(fact => fact.category === "confirmed");
  if (confirmed && !evidence.facts.some(fact => fact.category === "confirmed" && selected.includes(fact.id))) selected.unshift(confirmed.id);
  return { focus: selected };
}

export function strategyHandoff(value: unknown, evidence: Projection, audit: Audit): Strategy {
  const { plans } = object(value, ["plans"]);
  const normalized = list(plans, audit.focus.length ? 1 : 0, Math.min(4, audit.focus.length), entry => {
    const item = object(entry, ["id", "action", "alternative", "impact", "risk", "feasibility", "tradeoff"]);
    const id = one(item.id, audit.focus);
    const fact = evidence.facts.find(finding => finding.id === id)!;
    const allowed = [...choices[fact.ruleId], "leave_unchanged"] as const;
    const action = one(item.action, choices[fact.ruleId]);
    const alternative = one(item.alternative, allowed);
    if (alternative === action) throw new InvalidHandoff("alternative");
    const impact = one(item.impact, ratings), risk = one(item.risk, ratings), feasibility = one(item.feasibility, ratings);
    const priority = 100 * Number(fact.category === "confirmed") + 10 * severities.indexOf(fact.severity) +
      Math.round(10 * fact.confidence) + 3 * ratings.indexOf(impact) - 2 * ratings.indexOf(risk) + 2 * ratings.indexOf(feasibility);
    return { id, action, alternative, impact, risk, feasibility, tradeoff: one(item.tradeoff, tradeoffs), priority };
  });
  unique(normalized.map(plan => plan.id));
  return { plans: normalized.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)) };
}

export function guardianHandoff(value: unknown, evidence: Projection, strategy: Strategy): Guardian {
  const { reviews } = object(value, ["reviews"]);
  const ids = strategy.plans.map(plan => plan.id);
  const normalized = list(reviews, ids.length, ids.length, entry => {
    const item = object(entry, ["id", "decision", "rationale", "requiredChecks"]);
    const id = one(item.id, ids);
    const proposed = one(item.decision, dispositions);
    let rationale = one(item.rationale, rationales);
    const fact = evidence.facts.find(finding => finding.id === id)!;
    const plan = strategy.plans.find(candidate => candidate.id === id)!;
    const requiredChecks = new Set(unique(list(item.requiredChecks, 1, checks.length, check => one(check, checks))));
    requiredChecks.add("architecture_rescan").add("dart_static_analysis").add("package_tests");
    if (fact.relationships) requiredChecks.add("dependency_contracts");
    if (["AP010", "AP011", "AP102", "AP104"].includes(fact.ruleId)) requiredChecks.add("widget_behavior");
    if (fact.ruleId === "AP006") requiredChecks.add("repository_behavior");
    if (fact.category === "advisory") requiredChecks.add("source_equivalence_review");
    if (plan.action === "review_policy_exception" || plan.action === "review_size_threshold") requiredChecks.add("boundary_review");
    let decision = proposed;
    if (proposed === "review_ready" && (evidence.incomplete || fact.category === "advisory" || rationale !== "evidence_matches")) {
      decision = "defer";
      if (evidence.incomplete) rationale = "insufficient_evidence";
      else if (fact.category === "advisory") rationale = "advisory_needs_review";
    }
    return { id, decision, rationale, requiredChecks: [...requiredChecks] };
  });
  unique(normalized.map(review => review.id));
  return { reviews: normalized };
}

export function planningOptions(facts: Fact[]) {
  return facts.map(fact => ({ ...fact, options: [...choices[fact.ruleId], "leave_unchanged"] }));
}