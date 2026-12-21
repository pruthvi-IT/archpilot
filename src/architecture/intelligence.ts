import { measure } from "./declarations.js";
import { exception, graphRules, type AnalyzedFile } from "./graph-rules.js";
import type { Observation, Relationship, SourceRange, mapSnapshot } from "./inventory.js";
import { matchesPath, type Policy, type Role } from "./policy.js";
import { results, type Coverage, type Evidence } from "./results.js";
import type { RuleId } from "./rules.js";

const duplicateLimit = 12_000;
type Candidate = { path: string; anchor: string; range: SourceRange; tokens: number };

function inferredRole(file: AnalyzedFile, local: string, repository: boolean, concrete: boolean): Role | undefined {
  if (file.layer === "data" && repository) return "repositoryImplementation";
  if (!concrete || !["core", "data", "shared"].includes(file.layer)) return;
  const folders = local.split("/").slice(0, -1);
  if (folders.some(folder => ["network", "networking"].includes(folder))) return "networking";
  if (folders.some(folder => ["persistence", "storage"].includes(folder))) return "persistence";
}

export function architectureIntelligence(commit: string, policy: Policy) {
  const { emit, finish } = results(commit, policy);
  const files = new Map<string, AnalyzedFile>();
  const relations = new Map<string, Relationship>();
  const duplicateGroups = new Map<string, Candidate[]>();
  let candidates = 0;
  const coverage: Coverage = { analyzedFiles: 0, outOfScopeFiles: 0, excludedFiles: 0, unclassifiedFiles: 0,
    partialDeclarationFiles: 0, conditionalRelationships: 0, truncated: false };
  const observe: Observation = {
    source(file, text, line) {
      const local = file.project === "." ? file.path : file.path.slice(file.project.length + 1);
      if (!/^(lib|bin)\//.test(local)) { coverage.outOfScopeFiles++; return; }
      if (policy.exclusions.some(entry => matchesPath(file.path, entry.path))) { coverage.excludedFiles++; return; }
      const analyzed: AnalyzedFile = { ...file, widget: false };
      for (const entry of policy.classification) if (matchesPath(file.path, entry.path)) {
        if (entry.layer !== undefined) analyzed.layer = entry.layer;
        if (entry.feature !== undefined) analyzed.feature = entry.feature;
        if (entry.role !== undefined) analyzed.role = entry.role;
      }
      coverage.analyzedFiles++;
      if (analyzed.layer === "unclassified") coverage.unclassifiedFiles++;
      const facts = measure(text, line, policy.thresholds.duplicateTokens);
      if (facts.status === "partial") coverage.partialDeclarationFiles++;
      analyzed.widget = facts.classes.some(entry => entry.widget);
      analyzed.role ??= inferredRole(analyzed, local, facts.classes.some(entry => entry.repository), facts.classes.some(entry => entry.concrete));
      files.set(file.path, analyzed);

      function localFinding(id: RuleId, range: SourceRange, anchor: string, evidence: Evidence) {
        if (!exception(policy, id, file.path)) emit(id, file.path, range, [anchor], evidence);
      }
      function lines(id: RuleId, range: SourceRange, anchor: string, threshold: number) {
        const observed = range.endLine - range.startLine + 1;
        if (observed > threshold) localFinding(id, range, anchor, { detail: "Inclusive physical declaration span in lines.", observed, threshold });
      }
      for (const item of facts.classes) {
        lines(item.widget ? "AP010" : "AP008", item.range, item.anchor, item.widget ? policy.thresholds.widgetLines : policy.thresholds.classLines);
        if (item.forwarding) localFinding("AP103", item.range, item.anchor, { detail: "Class has one measured member, an expression forwarding to another receiver." });
      }
      for (const item of facts.functions) {
        lines("AP009", item.range, item.anchor, policy.thresholds.functionLines);
        if (item.widget && item.arithmetic > 0 && item.branches >= policy.thresholds.businessBranches) {
          localFinding("AP102", item.range, item.anchor, { detail: "Control-flow keywords paired with arithmetic in a widget method.",
            observed: item.branches, threshold: policy.thresholds.businessBranches, arithmetic: item.arithmetic });
        }
        if (item.build && item.widget && item.branches >= policy.thresholds.widgetBranches && item.constructors >= policy.thresholds.widgetConstructors) {
          localFinding("AP104", item.range, item.anchor, { detail: "Constructor-shaped calls in a build method with multiple control-flow keywords.",
            observed: item.constructors, threshold: policy.thresholds.widgetConstructors, branches: item.branches,
            branchThreshold: policy.thresholds.widgetBranches });
        }
        if (item.hash && policy.settings.AP101.enabled && !exception(policy, "AP101", file.path)) {
          if (candidates >= duplicateLimit) { coverage.truncated = true; continue; }
          const group = duplicateGroups.get(item.hash) ?? [];
          group.push({ path: file.path, anchor: item.anchor, range: item.range, tokens: item.tokens });
          duplicateGroups.set(item.hash, group);
          candidates++;
        }
      }
    },
    relationship(edge) {
      const key = JSON.stringify([edge.from, edge.scope, edge.kind, edge.to]);
      const prior = relations.get(key);
      if (!prior || (prior.conditional && !edge.conditional)) relations.set(key, edge);
    }
  };

  return { observe, analyze(inventory: Awaited<ReturnType<typeof mapSnapshot>>) {
    coverage.conditionalRelationships = [...relations.values()].filter(edge => edge.conditional && files.has(edge.from) &&
      (edge.scope !== "file" || files.has(edge.to))).length;
    graphRules(policy, files, relations.values(), emit);
    for (const group of duplicateGroups.values()) {
      const otherFile = group.find(entry => entry.path !== group[0].path);
      if (!otherFile) continue;
      for (const item of group) {
        const peer = item.path === group[0].path ? otherFile : group[0];
        emit("AP101", item.path, item.range, [item.anchor], { detail: "Exact lexical body match (excluding comments and whitespace) in a different file.",
          observed: item.tokens, threshold: policy.thresholds.duplicateTokens, peerPath: peer.path, peerRange: peer.range });
      }
    }
    return finish(coverage, inventory.warnings);
  } };
}