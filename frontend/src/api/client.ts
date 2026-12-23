import { z } from "zod";
import {
  ApiErrorSchema,
  FindingsResponseSchema,
  HandoffsResponseSchema,
  HealthResponseSchema,
  HealthScoreResponseSchema,
  IntegrationsResponseSchema,
  InventoryResponseSchema,
  MorningReportResponseSchema,
  ProposalsResponseSchema,
  ReadyResponseSchema, RepositoriesResponseSchema, WorkflowHistoryResponseSchema, ShiftResponseSchema, ShiftReportResponseSchema,
  ScanCreatedResponseSchema,
  WorkflowStatusResponseSchema
} from "../types/archpilot";

// Keep input syntax in step with src/architecture/snapshot.ts; the backend authorizes and resolves it.
export const ALIAS_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const COMMIT_SHA_PATTERN = /^[a-f0-9]{40}$/;
const BRANCH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/;

export class ArchPilotApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = "ArchPilotApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export function validateRepositoryAlias(alias: string): string {
  const trimmed = alias.trim();
  if (!ALIAS_PATTERN.test(trimmed)) {
    throw new Error("Use an approved repository alias: 1–40 lowercase letters, digits or hyphens, starting with a letter or digit. Do not enter a path.");
  }
  return trimmed;
}

export function validateRevision(revision: string): string {
  const trimmed = revision.trim();
  const explicitBranch = trimmed !== "HEAD" && trimmed.length <= 128 && !trimmed.includes("..") &&
    trimmed.split("/").every(part => BRANCH_SEGMENT.test(part) && !part.endsWith(".") && !part.endsWith(".lock"));
  if (!COMMIT_SHA_PATTERN.test(trimmed) && !explicitBranch) {
    throw new Error("Revision must be an explicit branch name or a full lowercase 40-character commit SHA.");
  }
  return trimmed;
}

async function requestJson<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers
    }
  });

  const text = await response.text();
  let parsedBody: unknown = null;
  if (text) {
    try {
      parsedBody = JSON.parse(text);
    } catch {
      throw new ArchPilotApiError(response.status, "INVALID_JSON", "Backend returned a non-JSON response.");
    }
  }

  if (!response.ok) {
    const apiErr = ApiErrorSchema.safeParse(parsedBody);
    if (apiErr.success) {
      throw new ArchPilotApiError(
        response.status,
        apiErr.data.error.code,
        apiErr.data.error.message,
        apiErr.data.error.requestId
      );
    }
    throw new ArchPilotApiError(response.status, "HTTP_ERROR", `Backend returned HTTP ${response.status}.`);
  }

  const validated = schema.safeParse(parsedBody);
  if (!validated.success) {
    const fields = validated.error.issues.slice(0, 3).map(issue => issue.path.join(".") || "response body");
    throw new ArchPilotApiError(502, "SCHEMA_MISMATCH", `Backend response did not match expected contract (${fields.join(", ")}).`);
  }
  return validated.data;
}

export const archpilotApi = {
  getHealth: () => requestJson("/health", HealthResponseSchema),
  getReady: () => requestJson("/ready", ReadyResponseSchema),
  getIntegrations: () => requestJson("/integrations", IntegrationsResponseSchema),
  getRepositories: () => requestJson("/repositories", RepositoriesResponseSchema),
  getWorkflowHistory: () => requestJson("/architecture-workflows", WorkflowHistoryResponseSchema),
  getShift: () => requestJson("/shifts/latest", ShiftResponseSchema),
  getShiftReport: () => requestJson("/shifts/latest/report", ShiftReportResponseSchema),

  startScan: (repository: string, revision: string) => {
    const safeRepo = validateRepositoryAlias(repository);
    const safeRevision = validateRevision(revision);
    return requestJson("/repository-scans", ScanCreatedResponseSchema, {
      method: "POST",
      body: JSON.stringify({ repository: safeRepo, revision: safeRevision })
    });
  },
  getInventory: (scanId: string) => requestJson(`/repository-scans/${encodeURIComponent(scanId)}`, InventoryResponseSchema),
  getFindings: (scanId: string) => requestJson(`/repository-scans/${encodeURIComponent(scanId)}/findings`, FindingsResponseSchema),
  getScanHealth: (scanId: string) => requestJson(`/repository-scans/${encodeURIComponent(scanId)}/health`, HealthScoreResponseSchema),

  startWorkflow: (params: {
    repository: string;
    commit: string;
    approveModelEvidence: boolean;
    approveSyntheticRefactoring?: boolean;
  }) => {
    const safeRepo = validateRepositoryAlias(params.repository);
    if (!COMMIT_SHA_PATTERN.test(params.commit.trim())) {
      throw new Error("Workflow requires an immutable 40-character commit SHA.");
    }
    return requestJson("/architecture-workflows", WorkflowStatusResponseSchema, {
      method: "POST",
      body: JSON.stringify({
        repository: safeRepo,
        commit: params.commit.trim(),
        approveModelEvidence: params.approveModelEvidence,
        ...(params.approveSyntheticRefactoring !== undefined
          ? { approveSyntheticRefactoring: params.approveSyntheticRefactoring }
          : {})
      })
    });
  },
  getWorkflowStatus: (jobId: string) =>
    requestJson(`/architecture-workflows/${encodeURIComponent(jobId)}`, WorkflowStatusResponseSchema),
  getWorkflowHandoffs: (jobId: string) =>
    requestJson(`/architecture-workflows/${encodeURIComponent(jobId)}/handoffs`, HandoffsResponseSchema),
  getWorkflowProposals: (jobId: string) =>
    requestJson(`/architecture-workflows/${encodeURIComponent(jobId)}/proposals`, ProposalsResponseSchema),
  getWorkflowReport: (jobId: string) =>
    requestJson(`/architecture-workflows/${encodeURIComponent(jobId)}/report`, MorningReportResponseSchema)
};
