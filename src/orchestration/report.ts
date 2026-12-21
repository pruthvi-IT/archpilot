import { createHash } from "node:crypto";
import { objectives, type Evidence, type Handoffs } from "./contracts.js";
import type { Job } from "./store.js";

export function plannedTasks(job: Job, evidence: Evidence | undefined, handoffs: Partial<Handoffs>) {
  if (!evidence || evidence.status !== "complete" || !handoffs.guardian || !handoffs.strategist) return [];
  return handoffs.strategist.plans.flatMap(plan => {
    const review = handoffs.guardian?.reviews.find(review => review.id === plan.id);
    const finding = evidence.findings.find(finding => finding.fingerprint === evidence.candidates[plan.id]);
    if (review?.decision !== "review_ready" || finding?.category !== "confirmed") return [];
    const id = createHash("sha256").update(JSON.stringify(["tirion-contract-v1", job.id, finding.fingerprint, plan.action])).digest("hex");
    return [{ id, kind: "tirion_architecture_task_v1", status: "blocked_worker_isolation", repository: job.repository,
      baseCommit: job.commit, findingIds: [finding.fingerprint],
      permittedScope: { candidatePaths: [finding.path], workerExecution: false, repositoryWrites: false, scopeExpansion: "requires_human_approval" },
      objective: objectives[plan.action], acceptanceCriteria: [
        `Show how the proposal addresses ${finding.ruleId} at the cited path and immutable base commit.`,
        "Preserve observable behavior and document any dependent path that would require separately approved scope.",
        "Record the outcome of each required regression check before claiming any code improvement."
      ], requiredChecks: review.requiredChecks, validation: "not_run" }];
  });
}

export function morningReport(job: Job, evidence: Evidence | undefined, handoffs: Partial<Handoffs>) {
  const recommendations = (handoffs.strategist?.plans ?? []).map(plan => {
    const review = handoffs.guardian?.reviews.find(review => review.id === plan.id);
    return { ...plan, findingId: evidence?.candidates[plan.id], objective: objectives[plan.action],
      alternativeObjective: objectives[plan.alternative], review: review ?? null, codeValidation: "not_run" };
  });
  const reviewed = recommendations.filter(item => item.review?.decision === "review_ready");
  const rejected = recommendations.filter(item => item.review?.decision === "reject");
  const deferred = recommendations.filter(item => !item.review || item.review.decision === "defer");
  const plannedFingerprints = new Set(recommendations.map(item => item.findingId));
  const proposal = job.proposal;
  const winner = proposal?.alternatives?.find(item => item.id === proposal.selected);
  const guardianReview = handoffs.guardian?.reviews.find(review => evidence?.candidates[review.id] === proposal?.findingId);
  const outstanding = ["No original repository was modified. No behavior or package verification has run.",
    ...(job.refactoringApproved ? ["Synthetic proposals are not authorized for production use. Developer approval is required for review, tests and any separate application."] :
      ["Tirion execution and repository writes are blocked pending worker isolation verification and human approval."])];
  if (proposal?.failure) outstanding.push(`Synthetic proposal: ${proposal.failure}.`);
  if (winner && guardianReview?.decision !== "review_ready") outstanding.push("Guardian did not approve the corresponding plan for human review.");
  const requiredVerification = winner?.change ? [...new Set([...winner.change.requiredChecks, ...(guardianReview?.requiredChecks ?? [])])]
    .map(check => ({ check, status: check === "architecture_rescan" ? "passed_on_synthetic_candidate" : "not_run" })) : [];
  if (job.failure) outstanding.push(`Workflow stopped: ${job.failure}.`);
  if (evidence?.status !== "complete") outstanding.push("Evidence is incomplete or unavailable; do not treat the report as a clean scan.");
  if (deferred.length) outstanding.push("Review deferred recommendations against the approved local source.");
  return { title: "ArchPilot Architecture Morning Report", jobId: job.id, repository: job.repository, commit: job.commit, policyId: job.policyId,
    generatedAt: job.endedAt, status: job.status, failure: job.failure, evidenceStatus: evidence?.status ?? "unavailable",
    evidenceGaps: evidence?.reasons ?? [], confirmedViolations: evidence?.findings.filter(finding => finding.category === "confirmed") ?? [],
    advisories: evidence?.findings.filter(finding => finding.category === "advisory") ?? [],
    prioritizedRecommendations: reviewed, rejectedSuggestions: rejected, deferredSuggestions: deferred,
    findingsWithoutPlan: evidence?.findings.filter(finding => !plannedFingerprints.has(finding.fingerprint)).length ?? 0,
    agentActivity: job.activity, modelRequests: job.requests, tirionTasks: plannedTasks(job, evidence, handoffs),
    sonar: { target: job.sonarEvidence ?? null, archpilot: "separate_project_not_used_for_target", candidate: "not_independently_analyzed" },
    refactoring: { status: proposal?.status ?? (job.refactoringApproved ? "queued" : "not_approved"), proposal: proposal ?? null,
      guardianReview: guardianReview ?? null, requiredVerification, developerApproval: "required_before_application" }, outstanding };
}
