import { z } from "zod";

export const severities = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof severities)[number];

export const categories = ["confirmed", "advisory"] as const;
export type Category = (typeof categories)[number];

export const layers = ["presentation", "domain", "data", "core", "shared", "unclassified"] as const;
export type Layer = (typeof layers)[number];

export const directiveKinds = ["import", "export", "part", "part_of"] as const;
export type DirectiveKind = (typeof directiveKinds)[number];

export const DataProvenanceSchema = z.enum([
  "live_repository",
  "synthetic_fixture",
  "preview_fixture",
  "unavailable",
  "not_run"
]);
export type DataProvenance = z.infer<typeof DataProvenanceSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string()
  })
});
export type ApiErrorPayload = z.infer<typeof ApiErrorSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal("ok")
});

export const ReadyResponseSchema = z.object({
  status: z.literal("ready")
});

export const GeminiStateSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["not_configured", "checking", "failed"]),
    model: z.string()
  }),
  z.object({
    status: z.literal("verified"),
    model: z.string(),
    traceId: z.string(),
    checkedAt: z.string()
  })
]);

export const IntegrationsResponseSchema = z.object({
  gemini: GeminiStateSchema,
  tirion: z.object({
    status: z.enum(["unverified", "disabled"]),
    repositoryWrites: z.literal("blocked"),
    isolation: z.literal("not_verified")
  }),
  sonar: z.object({
    status: z.enum(["configured", "not_configured"]),
    targets: z.array(z.object({ alias: z.string(), project: z.string(), branch: z.string(), scope: z.enum(["target", "archpilot"]),
      status: z.enum(["configured", "passing", "failed", "analyzed", "unavailable"]), reachable: z.literal(true).nullable(),
      analyzed: z.literal(true).nullable(), evidenceSource: z.literal("persisted_workflow").nullable(), observedAt: z.string().optional(),
      requestedRevision: z.string().optional(), gate: z.enum(["OK", "ERROR", "WARN", "NONE"]).optional(), reason: z.string().optional(),
      candidateVerified: z.literal(false) }))
  }).optional()
});
export type IntegrationsResponse = z.infer<typeof IntegrationsResponseSchema>;

export const RepositoryInfoSchema = z.object({
  alias: z.string(),
  kind: z.enum(["github", "local"]),
  identity: z.string(),
  commit: z.string(),
  scannedAt: z.string()
});

export const ScanCreatedResponseSchema = z.object({
  scanId: z.string(),
  repository: RepositoryInfoSchema
});
export type ScanCreatedResponse = z.infer<typeof ScanCreatedResponseSchema>;

export const InventoryResponseSchema = z.object({
  scanId: z.string(),
  repository: RepositoryInfoSchema,
  analysis: z.literal("dart-lexical"),
  sonarBaseline: z.object({
    project: z.string(), branch: z.string(), requestedRevision: z.string(), observedAt: z.string(), candidateVerified: z.literal(false)
  }).and(z.discriminatedUnion("status", [
    z.object({ status: z.literal("matched"), analyzedRevision: z.string(), analyzedAt: z.string(), analysisId: z.string(), gate: z.enum(["OK", "ERROR", "WARN"]) }),
    z.object({ status: z.literal("unavailable"), reason: z.string() })
  ])).optional(),
  projects: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["flutter", "dart"]),
      root: z.string(),
      declaredPackages: z.array(z.string())
    })
  ),
  features: z.array(
    z.object({
      name: z.string(),
      project: z.string(),
      files: z.number().int().nonnegative(),
      layers: z.array(z.enum(layers))
    })
  ),
  layerDistribution: z.partialRecord(z.enum(layers), z.number().int().nonnegative()),
  graph: z.object({
    files: z.array(
      z.object({
        path: z.string(),
        project: z.string(),
        layer: z.enum(layers),
        feature: z.string().optional()
      })
    ),
    edges: z.array(
      z.object({
        from: z.string(),
        to: z.string(),
        kind: z.enum(directiveKinds)
      })
    )
  }),
  externalPackages: z.array(
    z.object({
      name: z.string(),
      declared: z.boolean(),
      referenced: z.boolean()
    })
  ),
  unclassifiedFiles: z.array(z.string()),
  warnings: z.array(
    z.object({
      code: z.string(),
      count: z.number().int().nonnegative()
    })
  ),
  counts: z.object({
    treeEntries: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
    dependencies: z.number().int().nonnegative(),
    directives: z.number().int().nonnegative(),
    externalPackages: z.number().int().nonnegative()
  })
});
export type InventoryResponse = z.infer<typeof InventoryResponseSchema>;

const RangeSchema = z.object({
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1)
});

export const SeverityCountsSchema = z.object({
  info: z.number().int().nonnegative(),
  low: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  critical: z.number().int().nonnegative()
});
export type SeverityCounts = z.infer<typeof SeverityCountsSchema>;

export const FindingSchema = z.object({
  fingerprint: z.string(),
  ruleId: z.string(),
  category: z.enum(categories),
  path: z.string(),
  range: RangeSchema,
  severity: z.enum(severities),
  confidence: z.number().min(0).max(1),
  commit: z.string(),
  evidence: z.object({
    detail: z.string(),
    observed: z.number().int().nonnegative().optional(),
    threshold: z.number().int().nonnegative().optional(),
    branches: z.number().int().nonnegative().optional(),
    branchThreshold: z.number().int().nonnegative().optional(),
    arithmetic: z.number().int().nonnegative().optional(),
    peerPath: z.string().optional(),
    peerRange: RangeSchema.optional()
  }),
  impact: z.string(),
  recommendation: z.string(),
  relationships: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      range: RangeSchema,
      kind: z.enum(directiveKinds),
      conditional: z.boolean(),
      scope: z.enum(["file", "external", "sdk"])
    })
  )
});
export type Finding = z.infer<typeof FindingSchema>;

export const FindingsResponseSchema = z.object({
  scanId: z.string(),
  commit: z.string(),
  policyId: z.string(),
  summary: z.object({
    confirmed: SeverityCountsSchema,
    advisory: SeverityCountsSchema
  }),
  truncated: z.boolean(),
  findings: z.array(FindingSchema)
});
export type FindingsResponse = z.infer<typeof FindingsResponseSchema>;

export const HealthScoreResponseSchema = z.object({
  scanId: z.string(),
  commit: z.string(),
  policyId: z.string(),
  status: z.enum(["complete", "incomplete"]),
  score: z.number().int().min(0).max(100).nullable(),
  observedScore: z.number().int().min(0).max(100).nullable(),
  formula: z.literal("archpilot-health-v1"),
  points: z.number().int().nonnegative(),
  weights: SeverityCountsSchema,
  summary: z.object({
    confirmed: SeverityCountsSchema,
    advisory: SeverityCountsSchema
  }),
  coverage: z.object({
    analyzedFiles: z.number().int().nonnegative(),
    excludedFiles: z.number().int().nonnegative(),
    outOfScopeFiles: z.number().int().nonnegative(),
    unclassifiedFiles: z.number().int().nonnegative(),
    partialDeclarationFiles: z.number().int().nonnegative(),
    conditionalRelationships: z.number().int().nonnegative(),
    truncated: z.boolean()
  }),
  warnings: z.array(
    z.object({
      code: z.string(),
      count: z.number().int().nonnegative()
    })
  ),
  reasons: z.array(z.string()),
  disabledRules: z.array(z.string())
});
export type HealthScoreResponse = z.infer<typeof HealthScoreResponseSchema>;

export const WorkflowActivitySchema = z.object({
  at: z.string(),
  event: z.string(),
  node: z.string().optional(),
  attempt: z.number().optional(),
  code: z.string().optional(),
  runId: z.string().optional(),
  traceId: z.string().optional(),
  toolId: z.string().optional()
});

export const ModelAttemptSchema = z.object({
  number: z.number(),
  node: z.string(),
  at: z.string(),
  endedAt: z.string().optional(),
  httpStatus: z.number().optional(),
  code: z.string().optional()
});

export const WorkflowStatusResponseSchema = z.object({
  jobId: z.string(),
  status: z.enum(["queued", "running", "succeeded", "incomplete", "failed"]),
  repository: z.string(),
  commit: z.string(),
  policyId: z.string(),
  model: z.string(),
  requestBudget: z.number(),
  executions: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  failure: z.string().optional(),
  modelRequests: z.array(ModelAttemptSchema),
  taskIds: z.array(z.string()),
  workflowRunId: z.string().optional(),
  workflowTraceId: z.string().optional(),
  refactoringStatus: z.string(),
  provenance: z.enum(["live_repository", "synthetic_fixture"]).optional(),
  completedSteps: z.array(z.string()),
  nextSteps: z.array(z.string()),
  activity: z.array(WorkflowActivitySchema)
});
export type WorkflowStatusResponse = z.infer<typeof WorkflowStatusResponseSchema>;

export const HandoffsResponseSchema = z.object({
  jobId: z.string(),
  commit: z.string(),
  checkpointId: z.string().optional(),
  memoryIds: z.record(z.string(), z.string().optional()),
  handoffs: z.object({
    auditor: z.object({ focus: z.array(z.string()) }).optional(),
    strategist: z
      .object({
        plans: z.array(
          z.object({
            id: z.string(),
            action: z.string(),
            alternative: z.string(),
            impact: z.string(),
            risk: z.string(),
            feasibility: z.string(),
            tradeoff: z.string(),
            priority: z.number()
          })
        )
      })
      .optional(),
    guardian: z
      .object({
        reviews: z.array(
          z.object({
            id: z.string(),
            decision: z.enum(["review_ready", "reject", "defer"]),
            rationale: z.string(),
            requiredChecks: z.array(z.string())
          })
        )
      })
      .optional()
  })
});
export type HandoffsResponse = z.infer<typeof HandoffsResponseSchema>;

export const ProposalEditSchema = z.object({
  path: z.string(),
  before: z.string(),
  after: z.string()
});

export const ProposalAlternativeSchema = z.object({
  id: z.string(),
  status: z.enum(["architecture_passed", "rejected"]),
  reason: z.string().optional(),
  change: z
    .object({
      rationale: z.string(),
      risk: z.enum(["low", "medium", "high"]),
      requiredChecks: z.array(z.string()),
      edits: z.array(ProposalEditSchema)
    })
    .optional(),
  affectedFiles: z.array(z.string()).optional(),
  after: z
    .object({
      score: z.number().nullable(),
      status: z.enum(["complete", "incomplete"]),
      reasons: z.array(z.string()),
      confirmed: z.number(),
      advisories: z.number()
    })
    .optional(),
  newConfirmed: z.array(z.string()).optional(),
  findingsAddressed: z.array(z.string()).optional(),
  metrics: z
    .object({
      architectureImpact: z.number(),
      scope: z.number(),
      complexity: z.number(),
      regressionRisk: z.number(),
      verificationFeasibility: z.number()
    })
    .optional()
});

export const ProposalStateSchema = z.object({
  status: z.enum([
    "running",
    "interrupted",
    "no_eligible_finding",
    "worker_failed",
    "no_change",
    "rejected",
    "pending_verification"
  ]),
  findingId: z.string().optional(),
  failure: z.string().optional(),
  receipt: z
    .object({
      digest: z.string().regex(/^[a-f0-9]{16}$/),
      transport: z.literal("native_cli"),
      modelSteps: z.number().int().positive(),
      repositoryAccess: z.literal("none")
    })
    .optional(),
  before: z
    .object({
      score: z.number().nullable(),
      status: z.enum(["complete", "incomplete"]),
      reasons: z.array(z.string()),
      confirmed: z.number(),
      advisories: z.number()
    })
    .optional(),
  rationale: z.string().optional(),
  alternatives: z.array(ProposalAlternativeSchema).optional(),
  selected: z.string().optional(),
  verification: z.literal("not_run").optional()
});
export type ProposalState = z.infer<typeof ProposalStateSchema>;

export const BlockedDraftSchema = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  repository: z.string(),
  baseCommit: z.string(),
  findingIds: z.array(z.string()),
  permittedScope: z.object({
    candidatePaths: z.array(z.string()),
    workerExecution: z.boolean(),
    repositoryWrites: z.boolean(),
    scopeExpansion: z.string()
  }),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  requiredChecks: z.array(z.string()),
  validation: z.string()
});

export const ProposalsResponseSchema = z.object({
  jobId: z.string(),
  commit: z.string(),
  status: z.string(),
  proposal: ProposalStateSchema.nullable(),
  blockedDrafts: z.array(BlockedDraftSchema)
});
export type ProposalsResponse = z.infer<typeof ProposalsResponseSchema>;

export const SonarEvidenceSchema = z
  .object({
    binding: z.object({
      project: z.string(),
      branch: z.string(),
      scope: z.enum(["archpilot", "target"])
    }),
    requestedRevision: z.string(),
    observedAt: z.string(),
    candidateVerified: z.literal(false),
    status: z.enum(["unavailable", "matched"]),
    reason: z.string().optional(),
    analysisId: z.string().optional(),
    analyzedAt: z.string().optional(),
    gate: z.enum(["OK", "ERROR", "WARN", "NONE"]).optional(),
    failedConditions: z
      .array(
        z.object({
          metric: z.string(),
          actual: z.string().optional(),
          threshold: z.string().optional()
        })
      )
      .optional(),
    metrics: z.record(z.string(), z.number()).optional(),
    issueTotal: z.number().optional(),
    issues: z.array(z.object({ rule: z.string(), severity: z.string() })).optional(),
    issuesTruncated: z.boolean().optional()
  })
  .nullable();

export const MorningReportResponseSchema = z.object({
  title: z.string(),
  jobId: z.string(),
  repository: z.string(),
  commit: z.string(),
  policyId: z.string(),
  generatedAt: z.string().optional(),
  status: z.string(),
  failure: z.string().optional(),
  evidenceStatus: z.enum(["complete", "incomplete", "unavailable"]),
  evidenceGaps: z.array(z.string()),
  confirmedViolations: z.array(z.record(z.string(), z.unknown())),
  advisories: z.array(z.record(z.string(), z.unknown())),
  prioritizedRecommendations: z.array(z.record(z.string(), z.unknown())),
  rejectedSuggestions: z.array(z.record(z.string(), z.unknown())),
  deferredSuggestions: z.array(z.record(z.string(), z.unknown())),
  findingsWithoutPlan: z.number(),
  agentActivity: z.array(WorkflowActivitySchema),
  modelRequests: z.array(ModelAttemptSchema),
  tirionTasks: z.array(BlockedDraftSchema),
  sonar: z.object({
    target: SonarEvidenceSchema,
    archpilot: z.string(),
    candidate: z.string()
  }),
  refactoring: z.object({
    status: z.string(),
    proposal: ProposalStateSchema.nullable(),
    guardianReview: z.record(z.string(), z.unknown()).nullable(),
    requiredVerification: z.array(z.object({ check: z.string(), status: z.string() })),
    developerApproval: z.string()
  }),
  outstanding: z.array(z.string())
});
export type MorningReportResponse = z.infer<typeof MorningReportResponseSchema>;

export const RepositoriesResponseSchema = z.object({ repositories: z.array(z.object({ alias: z.string(), kind: z.enum(["github", "local"]) })) });
export const WorkflowHistoryResponseSchema = z.object({ workflows: z.array(z.object({ jobId: z.string().regex(/^[a-f0-9]{64}$/),
  repository: z.string(), commit: z.string().regex(/^[a-f0-9]{40}$/), createdAt: z.string(), updatedAt: z.string(),
  status: z.enum(["queued", "running", "succeeded", "incomplete", "failed"]), provenance: z.enum(["live_repository", "synthetic_fixture"]) })) });
const shiftSchema = z.object({
  state: z.enum(["running", "paused", "finished"]), startedAt: z.iso.datetime(), plannedEndAt: z.iso.datetime(), endedAt: z.iso.datetime().optional(),
  mode: z.literal("read_only_analysis"), tirion: z.literal("not_dispatched"), elapsedMs: z.number().nonnegative(),
  snapshots: z.array(z.object({ alias: z.string(), commit: z.string(), jobId: z.string().optional(), status: z.string(), failure: z.string().optional() })),
  events: z.array(z.object({ at: z.string(), kind: z.string(), alias: z.string().optional(), code: z.string().optional() }))
});
export const ShiftResponseSchema = z.object({ shift: shiftSchema.nullable() });
export const ShiftReportResponseSchema = z.object({ report: shiftSchema.extend({ distinctFindings: z.number().int().nonnegative(),
  distinctReviewReadyPlans: z.number().int().nonnegative(), modelRequestsUsed: z.number().int().nonnegative(),
  modelRequestCeiling: z.number().int().nonnegative() }).nullable() });
export type ShiftReport = z.infer<typeof ShiftReportResponseSchema>["report"];
export type WorkflowHistory = z.infer<typeof WorkflowHistoryResponseSchema>["workflows"];
export type Repositories = z.infer<typeof RepositoriesResponseSchema>["repositories"];

export interface ShiftSnapshot {
  alias: string;
  commit: string;
  jobId?: string;
  status: string;
  failure?: string;
}

export interface ShiftEvent {
  at: string;
  kind: string;
  alias?: string;
  code?: string;
}

export interface ShiftStatusView {
  key: string;
  state: "pending" | "running" | "paused" | "finished" | "unavailable";
  mode: "read_only_analysis";
  tirion: "not_dispatched";
  startedAt?: string;
  plannedEndAt?: string;
  endedAt?: string;
  elapsedMs?: number;
  plannedDurationHours: number;
  modelRequestsUsed?: number;
  modelRequestCeiling?: number;
  snapshots: ShiftSnapshot[];
  events: ShiftEvent[];
  provenance: DataProvenance;
  note?: string;
}
