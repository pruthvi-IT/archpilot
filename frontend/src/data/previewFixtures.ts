import type {
  FindingsResponse,
  HandoffsResponse,
  HealthScoreResponse,
  IntegrationsResponse,
  InventoryResponse,
  MorningReportResponse,
  ProposalsResponse,
  ShiftStatusView,
  WorkflowStatusResponse
} from "../types/archpilot";

export const PREVIEW_SCAN_ID = "preview-shoplite-baseline-0001";
export const PREVIEW_COMMIT = "b109651b2dd4bf4c605b0fc7e27da57dea956777";
export const PREVIEW_POLICY_ID = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
export const PREVIEW_JOB_ID = "98bf04c6bc6807a6000000000000000000000000000000000000000000000001";

export const previewIntegrations: IntegrationsResponse = {
  gemini: {
    status: "verified",
    model: "google:gemini-3.5-flash-lite",
    traceId: "4d49a44dbd351232",
    checkedAt: "2026-12-18T07:43:53.042Z"
  },
  tirion: {
    status: "unverified",
    repositoryWrites: "blocked",
    isolation: "not_verified"
  }
};

export const previewInventory: InventoryResponse = {
  scanId: PREVIEW_SCAN_ID,
  repository: {
    alias: "shoplite",
    kind: "local",
    identity: "shoplite (preview-fixture)",
    commit: PREVIEW_COMMIT,
    scannedAt: "2026-12-18T07:40:12.000Z"
  },
  analysis: "dart-lexical",
  projects: [
    {
      name: "shoplite",
      kind: "flutter",
      root: ".",
      declaredPackages: ["flutter", "http", "sqflite"]
    }
  ],
  features: [
    { name: "auth", project: ".", files: 4, layers: ["presentation", "domain", "data"] },
    { name: "catalog", project: ".", files: 6, layers: ["presentation", "domain", "data"] },
    { name: "cart", project: ".", files: 6, layers: ["presentation", "domain", "data"] },
    { name: "checkout", project: ".", files: 4, layers: ["presentation", "domain", "data"] },
    { name: "core", project: ".", files: 3, layers: ["core"] }
  ],
  layerDistribution: {
    presentation: 7,
    domain: 6,
    data: 7,
    core: 3,
    unclassified: 0
  },
  graph: {
    files: [
      { path: "lib/main.dart", project: ".", layer: "core", feature: "core" },
      { path: "lib/core/http_client.dart", project: ".", layer: "core", feature: "core" },
      { path: "lib/core/router.dart", project: ".", layer: "core", feature: "core" },
      { path: "lib/features/auth/presentation/login_screen.dart", project: ".", layer: "presentation", feature: "auth" },
      { path: "lib/features/auth/domain/auth_service.dart", project: ".", layer: "domain", feature: "auth" },
      { path: "lib/features/auth/data/auth_repository_impl.dart", project: ".", layer: "data", feature: "auth" },
      { path: "lib/features/catalog/presentation/catalog_screen.dart", project: ".", layer: "presentation", feature: "catalog" },
      { path: "lib/features/catalog/domain/product.dart", project: ".", layer: "domain", feature: "catalog" },
      { path: "lib/features/catalog/domain/catalog_repository.dart", project: ".", layer: "domain", feature: "catalog" },
      { path: "lib/features/catalog/data/catalog_repository_impl.dart", project: ".", layer: "data", feature: "catalog" },
      { path: "lib/features/cart/presentation/cart_screen.dart", project: ".", layer: "presentation", feature: "cart" },
      { path: "lib/features/cart/domain/cart_service.dart", project: ".", layer: "domain", feature: "cart" },
      { path: "lib/features/cart/data/cart_repository_impl.dart", project: ".", layer: "data", feature: "cart" },
      { path: "lib/features/checkout/presentation/checkout_screen.dart", project: ".", layer: "presentation", feature: "checkout" },
      { path: "lib/features/checkout/domain/checkout_service.dart", project: ".", layer: "domain", feature: "checkout" },
      { path: "lib/features/checkout/data/payment_gateway.dart", project: ".", layer: "data", feature: "checkout" }
    ],
    edges: [
      { from: "lib/main.dart", to: "lib/core/router.dart", kind: "import" },
      { from: "lib/features/catalog/presentation/catalog_screen.dart", to: "lib/features/catalog/data/catalog_repository_impl.dart", kind: "import" },
      { from: "lib/features/catalog/domain/catalog_repository.dart", to: "lib/features/catalog/data/catalog_repository_impl.dart", kind: "import" },
      { from: "lib/features/catalog/data/catalog_repository_impl.dart", to: "lib/features/catalog/domain/catalog_repository.dart", kind: "import" },
      { from: "lib/features/cart/presentation/cart_screen.dart", to: "lib/features/cart/domain/cart_service.dart", kind: "import" },
      { from: "lib/features/cart/domain/cart_service.dart", to: "lib/features/catalog/domain/product.dart", kind: "import" },
      { from: "lib/features/cart/domain/cart_service.dart", to: "lib/features/checkout/domain/checkout_service.dart", kind: "import" },
      { from: "lib/features/checkout/domain/checkout_service.dart", to: "lib/features/cart/domain/cart_service.dart", kind: "import" },
      { from: "lib/features/checkout/presentation/checkout_screen.dart", to: "lib/features/checkout/data/payment_gateway.dart", kind: "import" },
      { from: "lib/features/auth/presentation/login_screen.dart", to: "lib/core/http_client.dart", kind: "import" }
    ]
  },
  externalPackages: [
    { name: "flutter", declared: true, referenced: true },
    { name: "http", declared: true, referenced: true },
    { name: "sqflite", declared: true, referenced: true }
  ],
  unclassifiedFiles: [],
  warnings: [],
  counts: {
    treeEntries: 25,
    files: 23,
    dependencies: 18,
    directives: 42,
    externalPackages: 3
  }
};

export const previewHealth: HealthScoreResponse = {
  scanId: PREVIEW_SCAN_ID,
  commit: PREVIEW_COMMIT,
  policyId: PREVIEW_POLICY_ID,
  status: "complete",
  score: 13,
  observedScore: 13,
  formula: "archpilot-health-v1",
  points: 87,
  weights: { info: 0, low: 1, medium: 2, high: 4, critical: 8 },
  summary: {
    confirmed: { info: 0, low: 2, medium: 15, high: 17, critical: 0 },
    advisory: { info: 0, low: 1, medium: 1, high: 0, critical: 0 }
  },
  coverage: {
    analyzedFiles: 23,
    excludedFiles: 0,
    outOfScopeFiles: 2,
    unclassifiedFiles: 0,
    partialDeclarationFiles: 0,
    conditionalRelationships: 0,
    truncated: false
  },
  warnings: [],
  reasons: [],
  disabledRules: []
};

export const previewFindings: FindingsResponse = {
  scanId: PREVIEW_SCAN_ID,
  commit: PREVIEW_COMMIT,
  policyId: PREVIEW_POLICY_ID,
  summary: previewHealth.summary,
  truncated: false,
  findings: [
    {
      fingerprint: "f1a0000000000000000000000000000000000000000000000000000000000001",
      ruleId: "AP002",
      category: "confirmed",
      path: "lib/features/catalog/presentation/catalog_screen.dart",
      range: { startLine: 3, endLine: 3 },
      severity: "high",
      confidence: 1,
      commit: PREVIEW_COMMIT,
      evidence: {
        detail: "Presentation file imports data repository implementation directly.",
        peerPath: "lib/features/catalog/data/catalog_repository_impl.dart",
        peerRange: { startLine: 1, endLine: 12 }
      },
      impact: "Presentation declares a dependency that crosses the configured domain boundary.",
      recommendation: "Invoke the domain entry point and inject its implementation outside presentation.",
      relationships: [
        {
          from: "lib/features/catalog/presentation/catalog_screen.dart",
          to: "lib/features/catalog/data/catalog_repository_impl.dart",
          range: { startLine: 3, endLine: 3 },
          kind: "import",
          conditional: false,
          scope: "file"
        }
      ]
    },
    {
      fingerprint: "f1a0000000000000000000000000000000000000000000000000000000000002",
      ruleId: "AP003",
      category: "confirmed",
      path: "lib/features/catalog/domain/catalog_repository.dart",
      range: { startLine: 2, endLine: 2 },
      severity: "high",
      confidence: 1,
      commit: PREVIEW_COMMIT,
      evidence: {
        detail: "Unconditional import cycle between domain contract and data implementation.",
        peerPath: "lib/features/catalog/data/catalog_repository_impl.dart",
        peerRange: { startLine: 1, endLine: 1 }
      },
      impact: "These files form a cycle in the unconditional import/export graph.",
      recommendation: "Break the cycle by extracting a shared contract or reversing one dependency.",
      relationships: [
        {
          from: "lib/features/catalog/domain/catalog_repository.dart",
          to: "lib/features/catalog/data/catalog_repository_impl.dart",
          range: { startLine: 2, endLine: 2 },
          kind: "import",
          conditional: false,
          scope: "file"
        },
        {
          from: "lib/features/catalog/data/catalog_repository_impl.dart",
          to: "lib/features/catalog/domain/catalog_repository.dart",
          range: { startLine: 1, endLine: 1 },
          kind: "import",
          conditional: false,
          scope: "file"
        }
      ]
    },
    {
      fingerprint: "f1a0000000000000000000000000000000000000000000000000000000000003",
      ruleId: "AP004",
      category: "confirmed",
      path: "lib/features/cart/domain/cart_service.dart",
      range: { startLine: 4, endLine: 4 },
      severity: "high",
      confidence: 1,
      commit: PREVIEW_COMMIT,
      evidence: {
        detail: "Feature import cycle between cart and checkout.",
        peerPath: "lib/features/checkout/domain/checkout_service.dart",
        peerRange: { startLine: 2, endLine: 2 }
      },
      impact: "These features form a cycle in the unconditional import/export graph.",
      recommendation: "Define one direction through public feature APIs or extract a shared contract.",
      relationships: [
        {
          from: "lib/features/cart/domain/cart_service.dart",
          to: "lib/features/checkout/domain/checkout_service.dart",
          range: { startLine: 4, endLine: 4 },
          kind: "import",
          conditional: false,
          scope: "file"
        },
        {
          from: "lib/features/checkout/domain/checkout_service.dart",
          to: "lib/features/cart/domain/cart_service.dart",
          range: { startLine: 2, endLine: 2 },
          kind: "import",
          conditional: false,
          scope: "file"
        }
      ]
    },
    {
      fingerprint: "f1a0000000000000000000000000000000000000000000000000000000000004",
      ruleId: "AP011",
      category: "confirmed",
      path: "lib/features/auth/presentation/login_screen.dart",
      range: { startLine: 5, endLine: 5 },
      severity: "high",
      confidence: 0.95,
      commit: PREVIEW_COMMIT,
      evidence: {
        detail: "Widget imports networking client directly.",
        peerPath: "lib/core/http_client.dart"
      },
      impact: "A widget file directly imports a policy-identified networking or persistence dependency.",
      recommendation: "Call an injected domain/presentation API instead of importing infrastructure here.",
      relationships: [
        {
          from: "lib/features/auth/presentation/login_screen.dart",
          to: "lib/core/http_client.dart",
          range: { startLine: 5, endLine: 5 },
          kind: "import",
          conditional: false,
          scope: "file"
        }
      ]
    },
    {
      fingerprint: "f1a0000000000000000000000000000000000000000000000000000000000005",
      ruleId: "AP102",
      category: "advisory",
      path: "lib/features/cart/presentation/cart_screen.dart",
      range: { startLine: 28, endLine: 44 },
      severity: "medium",
      confidence: 0.55,
      commit: PREVIEW_COMMIT,
      evidence: {
        detail: "Build method contains conditional pricing arithmetic.",
        branches: 3,
        branchThreshold: 2,
        arithmetic: 2
      },
      impact: "Branching combined with arithmetic in a widget method may indicate business logic, but may also be UI logic.",
      recommendation: "Review the expression; move business decisions to a domain operation if warranted.",
      relationships: []
    },
    {
      fingerprint: "f1a0000000000000000000000000000000000000000000000000000000000006",
      ruleId: "AP104",
      category: "advisory",
      path: "lib/features/checkout/presentation/checkout_screen.dart",
      range: { startLine: 19, endLine: 58 },
      severity: "low",
      confidence: 0.65,
      commit: PREVIEW_COMMIT,
      evidence: {
        detail: "Combined widget construction and branching signals in build method.",
        observed: 14,
        threshold: 12
      },
      impact: "Combined widget construction and branching signals may make the build method hard to follow.",
      recommendation: "Review whether extracting branches or smaller widgets would improve readability.",
      relationships: []
    }
  ]
};

export const previewWorkflowStatus: WorkflowStatusResponse = {
  jobId: PREVIEW_JOB_ID,
  status: "succeeded",
  repository: "synthetic-fixture",
  commit: PREVIEW_COMMIT,
  policyId: PREVIEW_POLICY_ID,
  model: "google:gemini-3.5-flash-lite",
  requestBudget: 8,
  executions: 1,
  createdAt: "2026-12-18T07:43:38.000Z",
  updatedAt: "2026-12-18T07:43:53.042Z",
  startedAt: "2026-12-18T07:43:39.000Z",
  endedAt: "2026-12-18T07:43:53.042Z",
  modelRequests: [
    { number: 1, node: "auditor", at: "2026-12-18T07:43:40.000Z", endedAt: "2026-12-18T07:43:42.000Z", httpStatus: 200 },
    { number: 2, node: "auditor", at: "2026-12-18T07:43:42.500Z", endedAt: "2026-12-18T07:43:44.000Z", httpStatus: 200 },
    { number: 3, node: "strategist", at: "2026-12-18T07:43:44.500Z", endedAt: "2026-12-18T07:43:47.500Z", httpStatus: 200 },
    { number: 4, node: "guardian", at: "2026-12-18T07:43:50.000Z", endedAt: "2026-12-18T07:43:52.800Z", httpStatus: 200 }
  ],
  taskIds: ["tirion-task-001", "tirion-task-002"],
  workflowRunId: "omega-run-4d49a44dbd35",
  workflowTraceId: "4d49a44dbd351232",
  refactoringStatus: "pending_verification",
  completedSteps: ["input", "scan", "auditor", "strategist", "tirion", "guardian", "final"],
  nextSteps: [],
  activity: [
    { at: "2026-12-18T07:43:38.000Z", event: "job.model_evidence_approved" },
    { at: "2026-12-18T07:43:39.000Z", event: "job.started", attempt: 1 },
    { at: "2026-12-18T07:43:39.200Z", event: "workflow.started", runId: "omega-run-4d49a44dbd35" },
    { at: "2026-12-18T07:43:39.300Z", event: "workflow.step.started", node: "scan" },
    { at: "2026-12-18T07:43:39.900Z", event: "architecture.tool_verified", node: "scan", toolId: "db07caba264d6494" },
    { at: "2026-12-18T07:43:40.000Z", event: "workflow.step.started", node: "auditor" },
    { at: "2026-12-18T07:43:44.100Z", event: "workflow.step.finished", node: "auditor", traceId: "3501896bf398effe" },
    { at: "2026-12-18T07:43:44.300Z", event: "workflow.step.started", node: "strategist" },
    { at: "2026-12-18T07:43:47.700Z", event: "workflow.step.finished", node: "strategist", traceId: "9f38180a04056f8f" },
    { at: "2026-12-18T07:43:47.900Z", event: "tirion.dispatch_started", node: "tirion" },
    { at: "2026-12-18T07:43:49.800Z", event: "tirion.pending_verification", node: "tirion" },
    { at: "2026-12-18T07:43:50.000Z", event: "workflow.step.started", node: "guardian" },
    { at: "2026-12-18T07:43:52.900Z", event: "workflow.step.finished", node: "guardian", traceId: "7127dc350bda58b2" },
    { at: "2026-12-18T07:43:53.042Z", event: "job.succeeded" }
  ]
};

export const previewHandoffs: HandoffsResponse = {
  jobId: PREVIEW_JOB_ID,
  commit: PREVIEW_COMMIT,
  checkpointId: "ckpt-4d49a44dbd35",
  memoryIds: {
    auditor: "mem-auditor-3501",
    strategist: "mem-strategist-9f38",
    guardian: "mem-guardian-7127"
  },
  handoffs: {
    auditor: { focus: ["F1", "F2", "F3", "F4"] },
    strategist: {
      plans: [
        {
          id: "F1",
          action: "invoke_domain_entry",
          alternative: "move_wiring",
          impact: "high",
          risk: "low",
          feasibility: "high",
          tradeoff: "preserve_contract",
          priority: 132
        },
        {
          id: "F2",
          action: "extract_contract",
          alternative: "reverse_dependency",
          impact: "high",
          risk: "medium",
          feasibility: "medium",
          tradeoff: "less_coupling",
          priority: 124
        }
      ]
    },
    guardian: {
      reviews: [
        {
          id: "F1",
          decision: "review_ready",
          rationale: "evidence_matches",
          requiredChecks: ["architecture_rescan", "dart_static_analysis", "package_tests", "dependency_contracts"]
        },
        {
          id: "F2",
          decision: "review_ready",
          rationale: "evidence_matches",
          requiredChecks: ["architecture_rescan", "dart_static_analysis", "package_tests", "dependency_contracts"]
        }
      ]
    }
  }
};

export const previewProposals: ProposalsResponse = {
  jobId: PREVIEW_JOB_ID,
  commit: PREVIEW_COMMIT,
  status: "pending_verification",
  proposal: {
    status: "pending_verification",
    findingId: "f1a0000000000000000000000000000000000000000000000000000000000001",
    receipt: {
      digest: "0000000000000001",
      transport: "native_cli",
      modelSteps: 1,
      repositoryAccess: "none"
    },
    before: {
      score: 20,
      status: "complete",
      reasons: [],
      confirmed: 3,
      advisories: 0
    },
    rationale: "Replace direct presentation import of data repository implementation with domain contract entry point.",
    selected: "alt-1",
    verification: "not_run",
    alternatives: [
      {
        id: "alt-1",
        status: "architecture_passed",
        affectedFiles: ["lib/features/catalog/presentation/catalog_screen.dart"],
        after: {
          score: 100,
          status: "complete",
          reasons: [],
          confirmed: 0,
          advisories: 0
        },
        newConfirmed: [],
        findingsAddressed: ["AP002", "AP003", "AP006"],
        metrics: {
          architectureImpact: 80,
          scope: 1,
          complexity: 1,
          regressionRisk: 20,
          verificationFeasibility: 90
        },
        change: {
          rationale: "Route presentation dependency through domain catalog_repository contract instead of data impl.",
          risk: "low",
          requiredChecks: ["architecture_rescan", "dart_static_analysis", "package_tests", "dependency_contracts"],
          edits: [
            {
              path: "lib/features/catalog/presentation/catalog_screen.dart",
              before: "import '../data/catalog_repository_impl.dart';\nfinal repo = CatalogRepositoryImpl();",
              after: "import '../domain/catalog_repository.dart';\nfinal CatalogRepository repo;"
            }
          ]
        }
      },
      {
        id: "alt-2",
        status: "rejected",
        reason: "NO_TARGET_IMPROVEMENT",
        change: {
          rationale: "Re-export implementation from core barrel.",
          risk: "medium",
          requiredChecks: ["architecture_rescan", "dart_static_analysis", "package_tests"],
          edits: [
            {
              path: "lib/features/catalog/presentation/catalog_screen.dart",
              before: "import '../data/catalog_repository_impl.dart';",
              after: "import '../../../core/router.dart';"
            }
          ]
        }
      }
    ]
  },
  blockedDrafts: [
    {
      id: "tirion-task-001",
      kind: "tirion_architecture_task_v1",
      status: "blocked_worker_isolation",
      repository: "synthetic-fixture",
      baseCommit: PREVIEW_COMMIT,
      findingIds: ["f1a0000000000000000000000000000000000000000000000000000000000001"],
      permittedScope: {
        candidatePaths: ["lib/features/catalog/presentation/catalog_screen.dart"],
        workerExecution: false,
        repositoryWrites: false,
        scopeExpansion: "requires_human_approval"
      },
      objective: "Route the cited presentation dependency through an approved domain entry point.",
      acceptanceCriteria: [
        "Show how the proposal addresses AP002 at the cited path and immutable base commit.",
        "Preserve observable behavior and document any dependent path that would require separately approved scope."
      ],
      requiredChecks: ["architecture_rescan", "dart_static_analysis", "package_tests", "dependency_contracts"],
      validation: "not_run"
    }
  ]
};

export const previewMorningReport: MorningReportResponse = {
  title: "ArchPilot Architecture Morning Report",
  jobId: PREVIEW_JOB_ID,
  repository: "synthetic-fixture",
  commit: PREVIEW_COMMIT,
  policyId: PREVIEW_POLICY_ID,
  generatedAt: "2026-12-18T07:43:53.042Z",
  status: "succeeded",
  evidenceStatus: "complete",
  evidenceGaps: [],
  confirmedViolations: previewFindings.findings.filter((f) => f.category === "confirmed"),
  advisories: previewFindings.findings.filter((f) => f.category === "advisory"),
  prioritizedRecommendations: previewHandoffs.handoffs.strategist?.plans ?? [],
  rejectedSuggestions: [],
  deferredSuggestions: [],
  findingsWithoutPlan: 2,
  agentActivity: previewWorkflowStatus.activity,
  modelRequests: previewWorkflowStatus.modelRequests,
  tirionTasks: previewProposals.blockedDrafts,
  sonar: {
    target: null,
    archpilot: "separate_project_not_used_for_target",
    candidate: "not_independently_analyzed"
  },
  refactoring: {
    status: "pending_verification",
    proposal: previewProposals.proposal,
    guardianReview: previewHandoffs.handoffs.guardian?.reviews[0] ?? null,
    requiredVerification: [
      { check: "architecture_rescan", status: "passed_on_synthetic_candidate" },
      { check: "dart_static_analysis", status: "not_run" },
      { check: "package_tests", status: "not_run" },
      { check: "dependency_contracts", status: "not_run" }
    ],
    developerApproval: "required_before_application"
  },
  outstanding: [
    "No original repository was modified. No behavior or package verification has run.",
    "Synthetic proposals are not authorized for production use. Developer approval is required for review, tests and any separate application.",
    "Candidate behaviour verification remains separate.",
    "Six-hour shift is pending."
  ]
};

export const pendingShiftStatus: ShiftStatusView = {
  key: "archpilot-nightly-pending",
  state: "pending",
  mode: "read_only_analysis",
  tirion: "not_dispatched",
  plannedDurationHours: 6,
  snapshots: [],
  events: [],
  provenance: "unavailable",
  note: "Preview only. This fixture is not evidence of a scheduled or executed shift."
};
