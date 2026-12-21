import { cycles, type Arc } from "./cycles.js";
import type { Relationship, SourceFile } from "./inventory.js";
import { compareStableKeys } from "./order.js";
import { matchesPath, type Policy, type Role } from "./policy.js";
import type { RuleId } from "./rules.js";
import type { Emit } from "./results.js";

export type AnalyzedFile = SourceFile & { role?: Role; widget: boolean };
const dependencies = (edge: Relationship) => edge.kind === "import" || edge.kind === "export";
const featureOf = (file: AnalyzedFile) => file.feature === undefined ? undefined : `${file.project}\0${file.feature}`;

export function exception(policy: Policy, rule: RuleId, from: string, to?: string) {
  return policy.exceptions.some(entry => entry.rule === rule && matchesPath(from, entry.from) &&
    (entry.to === undefined || (to !== undefined && matchesPath(to, entry.to))));
}

export function graphRules(policy: Policy, files: Map<string, AnalyzedFile>, relationships: Iterable<Relationship>, emit: Emit) {
  const fileArcs: Arc<Relationship>[] = [];
  const featureArcs: Arc<Relationship>[] = [];
  const fanOut = new Map<string, Map<string, Relationship>>();
  const packages = new Set(policy.infrastructurePackages.map(name => `package:${name}`));
  for (const edge of relationships) {
    if (!dependencies(edge)) continue;
    const from = files.get(edge.from);
    const to = edge.scope === "file" ? files.get(edge.to) : undefined;
    if (!from || (edge.scope === "file" && !to)) continue;
    const pair = [edge.scope, edge.kind, edge.to];
    const direct = (id: RuleId, detail: string) => {
      if (!exception(policy, id, edge.from, edge.to)) emit(id, edge.from, edge.range, pair, { detail }, [edge]);
    };
    if (!edge.conditional) {
      if (!exception(policy, "AP007", edge.from, edge.to)) {
        const targets = fanOut.get(edge.from) ?? new Map();
        if (!targets.has(edge.to)) targets.set(edge.to, edge);
        fanOut.set(edge.from, targets);
      }
      if (to && !exception(policy, "AP003", edge.from, edge.to)) fileArcs.push({ from: edge.from, to: edge.to, evidence: edge });
    }
    if (from.widget && edge.kind === "import" && (packages.has(edge.to) || to?.role === "networking" || to?.role === "persistence")) {
      direct("AP011", "Direct import from a recognized widget file to a configured infrastructure dependency.");
    }
    if (!to) continue;
    if (from.role !== "composition") {
      if (from.layer !== "unclassified" && to.layer !== "unclassified" && !policy.allowedLayers[from.layer].includes(to.layer)) {
        direct("AP001", `Declared layer dependency: ${from.layer} → ${to.layer}.`);
      }
      if (from.layer === "presentation" && (to.layer === "data" || policy.domainBoundaries.some(boundary =>
        matchesPath(from.path, boundary.from) && matchesPath(to.path, boundary.to)))) {
        direct("AP002", "Presentation depends directly on data or another protected path in the configured boundary.");
      }
      if ((from.layer === "presentation" || from.layer === "domain") && to.role === "repositoryImplementation") {
        direct("AP006", "Domain or presentation directly depends on a concrete repository implementation path.");
      }
    }
    const source = featureOf(from), target = featureOf(to);
    if (!source || !target || source === target) continue;
    if (!policy.featureAllowances.some(allowance => matchesPath(from.path, allowance.from) && matchesPath(to.path, allowance.to))) {
      direct("AP005", "Direct import or export between different feature identities without an allowance.");
    }
    if (!edge.conditional && !exception(policy, "AP004", edge.from, edge.to)) featureArcs.push({ from: source, to: target, evidence: edge });
  }
  for (const [path, targets] of fanOut) if (targets.size > policy.thresholds.fanOut) {
    const edges = [...targets.values()].slice(0, 24);
    emit("AP007", path, edges[0].range, [], { detail: "Distinct unconditional direct dependency targets.", observed: targets.size,
      threshold: policy.thresholds.fanOut }, edges);
  }
  reportCycles("AP003", fileArcs, "Files in the strongly connected component.");
  reportCycles("AP004", featureArcs, "Feature identities in the strongly connected component.");

  function reportCycles(id: "AP003" | "AP004", arcs: Arc<Relationship>[], detail: string) {
    if (!policy.settings[id].enabled) return;
    for (const { component, witness } of cycles(arcs)) {
      const first = witness[0];
      // The v1 fingerprint hashes the ordered anchor and, for AP004, the first feature key.
      const anchor = [...component].sort(compareStableKeys);
      emit(id, first.from, first.range, anchor, { detail, observed: component.length }, witness,
        id === "AP004" ? anchor[0] : first.from);
    }
  }
}