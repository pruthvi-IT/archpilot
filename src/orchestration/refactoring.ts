import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { architectureIntelligence } from "../architecture/intelligence.js";
import { mapSnapshot } from "../architecture/inventory.js";
import { localSnapshot } from "../architecture/local.js";
import type { Policy } from "../architecture/policy.js";
import type { ApprovedSource, Snapshot } from "../architecture/snapshot.js";
import type { TirionConfig } from "../config.js";
import { runTirionProposal, WorkerError } from "../tirion.js";
import { objectives, type Evidence, type Strategy } from "./contracts.js";
import { allowedPath, ProposalError, proposalPrompt, proposalSchema, readProposal, refactoringRules, sourceDigest,
  validateAlternative, verifySourceText, type CandidateFailure, type RefactoringTask } from "./refactoring-contract.js";

async function analyze(snapshot: Snapshot, policy: Policy, signal: AbortSignal) {
  const engine = architectureIntelligence(snapshot.commit, policy);
  return engine.analyze(await mapSnapshot(snapshot, signal, engine.observe));
}
type Analysis = Awaited<ReturnType<typeof analyze>>;
function summary(result: Analysis) {
  return { score: result.health.score, status: result.health.status, reasons: result.health.reasons,
    confirmed: result.findings.filter(finding => finding.category === "confirmed").length,
    advisories: result.findings.filter(finding => finding.category === "advisory").length };
}
type Comparison = {
  id: string; status: "architecture_passed" | "rejected"; reason?: CandidateFailure;
  change?: ReturnType<typeof validateAlternative>["candidate"];
  affectedFiles?: string[]; after?: ReturnType<typeof summary>; newConfirmed?: string[]; findingsAddressed?: string[];
  metrics?: { architectureImpact: number; scope: number; complexity: number; regressionRisk: number; verificationFeasibility: number };
};
type Worker = typeof runTirionProposal;
export type ProposalState = {
  status: "running" | "interrupted" | "no_eligible_finding" | "worker_failed" | "no_change" | "rejected" | "pending_verification";
  findingId?: string; task?: Omit<RefactoringTask, "sourceEvidence">; failure?: WorkerError["code"] | CandidateFailure | "VALIDATION_FAILED";
  receipt?: Awaited<ReturnType<Worker>>["receipt"]; workerDiagnostic?: WorkerError["diagnostic"];
  before?: ReturnType<typeof summary>; rationale?: string;
  alternatives?: Comparison[]; selected?: string; verification?: "not_run";
};
type Admission = { root: string; commit: string; paths: readonly string[]; git: string; tirion: TirionConfig };
export type Refactoring = {
  admits(source: ApprovedSource, commit: string): boolean;
  evaluate(evidence: Evidence, strategy: Strategy, policy: Policy, signal: AbortSignal): Promise<ProposalState>;
};

// The production backend never constructs this capability. Only the explicitly approved synthetic
// harness supplies a fresh, pinned, host-owned fixture. No path, source or command comes from Gemini.
export function syntheticRefactoring(approval: Admission, worker: Worker = runTirionProposal): Refactoring {
  const paths = [...approval.paths];
  if (!paths.length || paths.length > 5 || !paths.every(allowedPath) || new Set(paths.map(path => path.toLowerCase())).size !== paths.length) {
    throw new Error("Invalid synthetic refactoring scope");
  }
  return {
    admits: (source, commit) => source.kind === "local" && source.path === approval.root && approval.commit === commit,
    async evaluate(evidence, strategy, policy, signal) {
      const plan = strategy.plans.find(plan => evidence.findings.some(finding => finding.fingerprint === evidence.candidates[plan.id] &&
        paths.includes(finding.path) && refactoringRules.some(rule => rule === finding.ruleId)));
      const finding = evidence.findings.find(finding => finding.fingerprint === evidence.candidates[plan?.id ?? ""]);
      if (!plan || !finding || evidence.status !== "complete") return { status: "no_eligible_finding" };
      const target = { findingId: finding.fingerprint, verification: "not_run" } as const;
      try {
        if (approval.commit !== evidence.commit || policy.id !== evidence.policyId) throw new ProposalError("STALE_SNAPSHOT");
        return await localSnapshot(approval.root, approval.git)(approval.commit, signal, async snapshot => {
          const before = await analyze(snapshot, policy, signal);
          if (before.health.status !== "complete" || !before.findings.some(item => item.fingerprint === finding.fingerprint)) {
            throw new ProposalError("STALE_SNAPSHOT");
          }
          const source = new Map<string, string>();
          let bytes = 0;
          for (const path of paths) {
            const entry = snapshot.entries.find(entry => entry.path === path);
            if (!entry?.regular || entry.size === undefined || entry.size > 6_000) throw new ProposalError("UNAUTHORIZED_PATH");
            bytes += entry.size;
            if (bytes > 8_000) throw new ProposalError("EXCESSIVE_SCOPE");
            let text: string;
            try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await snapshot.read(entry)); }
            catch { throw new ProposalError("NON_TEXT_CHANGE"); }
            verifySourceText(text);
            source.set(path, text);
          }
          const task: RefactoringTask = { finding, baseCommit: snapshot.commit, permittedFiles: paths,
            objective: objectives[plan.action], alternativeObjective: objectives[plan.alternative],
            sourceEvidence: [...source].map(([path, text]) => ({ path, text, digest: sourceDigest(text) })),
            acceptanceCriteria: ["Address the cited finding without new confirmed violations.", "Preserve the public contract; verify behavior before claiming equivalence.",
              "Do not expand the existing Dart-only scope or alter dependency manifests, tests or credentials."],
            requiredChecks: ["architecture_rescan", "dart_static_analysis", "package_tests", ...(finding.ruleId === "AP102" ? ["widget_behavior" as const] : ["dependency_contracts" as const])] };
          const { sourceEvidence: _private, ...publicTask } = task;
          const context = { ...target, task: publicTask, before: summary(before) };
          let run: Awaited<ReturnType<Worker>>;
          try { run = await worker(approval.tirion, { input: proposalPrompt(task), schema: proposalSchema, signal }); }
          catch (error) {
            signal.throwIfAborted();
            return { ...context, status: "worker_failed", failure: error instanceof WorkerError ? error.code : "RUN_FAILED",
              workerDiagnostic: error instanceof WorkerError ? error.diagnostic : undefined };
          }
          signal.throwIfAborted();
          const received = { ...context, receipt: run.receipt };
          try {
            const proposal = readProposal(run.output, task);
            return { ...received, ...await compare(proposal, task, source, snapshot, before, policy, signal) };
          } catch (error) {
            signal.throwIfAborted();
            return { ...received, status: "rejected", failure: error instanceof ProposalError ? error.code : "VALIDATION_FAILED" };
          }
        });
      } catch (error) {
        signal.throwIfAborted();
        return { ...target, status: "rejected", failure: error instanceof ProposalError ? error.code : "VALIDATION_FAILED" };
      }
    }
  };
}

async function compare(proposal: ReturnType<typeof readProposal>, task: RefactoringTask, source: Map<string, string>,
    snapshot: Snapshot, before: Analysis, policy: Policy, signal: AbortSignal): Promise<Pick<ProposalState, "status" | "alternatives" | "selected" | "rationale">> {
  const alternatives: Comparison[] = [];
  const seen = new Set<string>();
  for (const raw of proposal.alternatives) {
    signal.throwIfAborted();
    const id = `alternative-${alternatives.length + 1}`;
    try {
      const { candidate, files, lines } = validateAlternative(raw, task, source);
      const signature = sourceDigest(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b))));
      if (seen.has(signature)) throw new ProposalError("DUPLICATE_ALTERNATIVE");
      seen.add(signature);
      const after = await materialize(snapshot, files, policy, signal);
      const old = new Set(before.findings.filter(item => item.category === "confirmed").map(item => item.fingerprint));
      const current = new Set(after.findings.map(item => item.fingerprint));
      const newConfirmed = after.findings.filter(item => item.category === "confirmed" && !old.has(item.fingerprint)).map(item => item.fingerprint);
      const findingsAddressed = before.findings.filter(item => !current.has(item.fingerprint)).map(item => item.fingerprint);
      const reason = after.health.status !== "complete" ? "INCOMPLETE_VALIDATION" : newConfirmed.length ? "ARCHITECTURE_REGRESSION" :
        current.has(task.finding.fingerprint) ? "NO_TARGET_IMPROVEMENT" : undefined;
      const metrics = { architectureImpact: before.health.points - after.health.points, scope: files.size, complexity: lines,
        regressionRisk: ["low", "medium", "high"].indexOf(candidate.risk), verificationFeasibility: candidate.requiredChecks.length };
      alternatives.push({ id, status: reason ? "rejected" : "architecture_passed", reason, change: candidate,
        affectedFiles: [...files.keys()], after: summary(after), newConfirmed, findingsAddressed, metrics });
    } catch (error) {
      signal.throwIfAborted();
      alternatives.push({ id, status: "rejected", reason: error instanceof ProposalError ? error.code : "INCOMPLETE_VALIDATION" });
    }
  }
  const [best] = alternatives.filter(item => item.status === "architecture_passed").sort((a, b) => {
    const x = a.metrics!, y = b.metrics!;
    return y.architectureImpact - x.architectureImpact || x.scope - y.scope || x.complexity - y.complexity ||
      x.regressionRisk - y.regressionRisk || x.verificationFeasibility - y.verificationFeasibility || a.id.localeCompare(b.id);
  });
  return { status: proposal.recommendation === "no_change" ? "no_change" : best ? "pending_verification" : "rejected",
    alternatives, selected: proposal.recommendation === "compare" ? best?.id : undefined, rationale: proposal.rationale };
}

async function materialize(base: Snapshot, files: ReadonlyMap<string, string>, policy: Policy, signal: AbortSignal) {
  // The candidate repository is an overlay: a private, fresh write layer over immutable Git blobs.
  // Only the host writes validated text with exclusive creation. No checkout, subprocess, or tests run against it.
  const root = await mkdtemp(join(await realpath(tmpdir()), "archpilot-candidate-"));
  try {
    const entries = base.entries.map(entry => {
      const text = files.get(entry.path);
      if (text === undefined) return entry;
      return { ...entry, size: Buffer.byteLength(text), oid: `overlay:${sourceDigest(text)}` };
    });
    for (const [path, text] of files) {
      signal.throwIfAborted();
      const destination = join(root, ...path.split("/"));
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, text, { flag: "wx", mode: 0o600 });
    }
    return await analyze({ commit: base.commit, entries, async read(entry) {
      const text = files.get(entry.path);
      if (text === undefined) return base.read(entry);
      const blob = await readFile(join(root, ...entry.path.split("/")));
      if (!blob.equals(Buffer.from(text))) throw new ProposalError("STALE_SNAPSHOT");
      return blob;
    } }, policy, signal);
  } finally { await rm(root, { recursive: true, force: true }); }
}
