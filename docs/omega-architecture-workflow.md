# Step 7: Durable Omega architecture reviews

ArchPilot runs one native Omega graph: **input → pinned architecture scan → Architecture Auditor → Refactoring Strategist → Verification Guardian → final**. The scan node calls the existing Step 5/6 engine. The Auditor must get a real Omega tool receipt for the scanned findings. The three agents then submit typed tool handoffs; ArchPilot validates the submitted values and their references before allowing the next agent to run. Unknown finding IDs, invalid alternatives and incomplete review coverage do not become handoffs. The validated handoffs are checkpointed and stored in a per-job Omega `FileMemoryStore`; agents cannot recall arbitrary memory or call shell, Git, Tirion, or network tools.

The Strategist compares rule-specific actions with a different alternative and rates impact, risk, and feasibility. Within the proposed plans, order uses a confirmed-finding bonus (100), severity rank (×10), rounded confidence (×10), then `3×impact − 2×risk + 2×feasibility` using ratings 0–2. The Guardian independently reviews the evidence, proposed action and alternative, and chooses the regression checks. `review_ready` only means **ready for human review**. Incomplete scans and advisories cannot produce review-ready change proposals. No code was applied or checked; every Tirion contract is a blocked draft with stable IDs, a pinned commit, candidate paths, acceptance criteria and required checks. A host must verify worker isolation and obtain separate approval before any dispatch or write action. Nothing here runs Tirion.

## Run the live synthetic verification

Requires Node.js 22.18+ (Node 22), installed dependencies, a trusted native Git executable, and a runtime `GEMINI_API_KEY` in the ignored `.env` or injected by the operator. Never print or pass the key in arguments. This command creates a temporary Git commit from `tests/fixtures/flutter_shop` plus its Step 6 overlay and uses `google:gemini-3.5-flash-lite`. It does not scan or change a real repository. It consumes live Gemini requests and prints a **sanitized synthetic receipt**: no provider bodies, prompts, credentials, local paths, raw trace IDs or tool arguments. Running it again creates a new synthetic approval/binding and can consume quota again.

```powershell
node --env-file-if-exists=.env --import tsx scripts/run-architecture-workflow.ts --approve-synthetic-gemini
```

The [recorded live synthetic receipt](omega-live-receipt.json) shows four successful Gemini requests, three Omega agents, five tool receipts, and three validated handoffs. The scan had 18 confirmed violations and 5 advisories. The Guardian marked four proposals ready for human review; all four Tirion task drafts remained blocked, and no code checks ran against a change.

## Start a workflow through Fastify

1. Follow the [Step 5 approval guide](repository-ingestion.md) to approve the exact repository alias and configure Git if local. Consider the [Step 6 policy guide](architecture-intelligence.md). Approving inventory access alone does **not** authorize model disclosure. Review the Step 7 projection before enabling any real repository.
2. In the backend terminal authorize a comma-separated subset of your already approved aliases for **sanitized Gemini evidence only**. Bring your own runtime key; keep the service on loopback. The example uses `shop`.

   ```powershell
   $env:ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES = 'shop'
   $env:OMEGA_MODEL = 'google:gemini-3.5-flash-lite'
   $env:ARCHPILOT_WORKFLOW_MODEL_REQUESTS = '8'
   $env:ARCHPILOT_WORKFLOW_TIMEOUT_SECONDS = '180'
   npm.cmd run backend
   ```

3. In a second terminal, after reviewing the approved commit, submit one full lowercase SHA. Set `approveModelEvidence` to `true` only if you authorize this projection to be sent to Gemini. The workflow rejects branches, unapproved aliases and browser-origin requests.

   ```powershell
   $base = 'http://127.0.0.1:3000'
   $commit = Read-Host 'Approved full 40-character commit SHA'
   $body = @{ repository = 'shop'; commit = $commit; approveModelEvidence = $true } | ConvertTo-Json -Compress
   $job = Invoke-RestMethod -Method Post -Uri "$base/architecture-workflows" -ContentType 'application/json' -Body $body
   $url = "$base/architecture-workflows/$($job.jobId)"
   Invoke-RestMethod -Uri $url | ConvertTo-Json -Depth 8
   Invoke-RestMethod -Uri "$url/handoffs" | ConvertTo-Json -Depth 12
   # Once the job is succeeded, incomplete, or failed:
   Invoke-RestMethod -Uri "$url/report" | ConvertTo-Json -Depth 14
   ```

`POST /architecture-workflows` returns `202` for queued/running work and `200` for a duplicate terminal job. Its deterministic job ID binds workflow version, alias/source, SHA, policy digest and model. Repeated submissions are lookups, not new jobs. `GET /architecture-workflows/:jobId` shows timestamps, retry/HTTP attempts, checkpointed steps and terminal failure codes. `/handoffs` returns only published handoffs; `/report` returns `409` until terminal. The morning report lists confirmed violations, advisories, prioritized and rejected/deferred plans, agent activity, blocked Tirion contracts, and outstanding work. A failed job may still show earlier validated partial results; this is not a success. A host scheduler can submit the same approved SHA after local review and poll the fixed job ID without re-running finished work. Step 7 does not install a cron entry, enable automatic approvals, or run a six-hour job.

## Recovery, limits and privacy

- The runner saves Omega checkpoints synchronously after supersteps and calls `AgentWorkflowRunner.resume` when the backend reopens an unfinished job. Completed nodes and published handoffs are restored. An interrupted node can run again; an outbound call charged just before interruption can be billed again. Model request slots are reserved durably **before** sending and are never refunded on ambiguous interruption. No exactly-once external inference or multi-host/failover claim is made.
- The default `runs/private/` contains `workflow.sqlite`, timestamped `events.jsonl`, and the per-job encrypted Omega memory files/keys. Git ignores `runs/`. Optionally set `ARCHPILOT_WORKFLOW_RUNS_DIR` to an absolute private directory on the same host, separate from every approved local target. Keep the database and memory files/keys together with private ACLs. SQLite stores local finding paths; logs project only safe event names, timestamps, request statuses and receipt IDs. There is no trace egress, no raw model output persistence, and no provider-error-body logging. Do not publish the directory or deploy it on a shared/network filesystem. A live PID protects claimed jobs; recovery assumes the same host. File storage errors fail closed and require operator investigation.
- The workflow supports 4–24 HTTP model requests per job (default 8), a 30–600 second wall-clock deadline (default 180, starting when claimed and counting downtime), and at most four worker executions. Transient provider-network/5xx failures get at most one native Omega node retry while there is budget. Quota (`429`), authorization failures, invalid handoffs, deadline expiration and exhausted budgets have explicit failure outcomes; no automatic quota retry or provider fallback. Restart under the same authorized alias, policy and model before the deadline. A changed approval/policy/model will not silently continue the job. Terminal jobs are not automatically replayed.
- The model receives at most 12 finding candidates: up to eight confirmed and four advisory. It sees aliases such as `F1`, static rule descriptions, severity/confidence, numeric evidence, conditional/relationship counts, completeness, and the closed planning and review vocabularies. It does **not** receive repository identifiers, commit SHA, filenames, raw dependency paths or source, package manifests, credentials in prompts, or operator exception notes. The Gemini API credential is used only as authentication to the fixed Google endpoint. Full local counts and compact location evidence remain in the local report; a finding omitted from model review is not resolved. A code reviewer must inspect the actual commit before accepting any plan.
- This uses the installed `@future-agi/omega-core` workflow runner and provider registry, `@future-agi/omega-sdk` tools, and `@future-agi/omega-memory` file store. It follows the [official Omega repository](https://github.com/future-agi/omega), [cookbook 39](https://docs.futureagi.com/docs/omega/cookbook/39-crash-safe-workflow/) for checkpoint-and-resume, [cookbook 41](https://docs.futureagi.com/docs/omega/cookbook/41-nightly-scheduled-agent/) for stable scheduling identity and one result per submission key, and [cookbook 52](https://docs.futureagi.com/docs/omega/cookbook/52-supervise-cli-subagents/) for keeping worker admission separate from planning. It does not use the CLI worker's tool stubs or claim that a scope contract confines a foreign worker.

## Verify locally

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:coverage
npm.cmd audit --audit-level=low
npm.cmd run check:docker-entrypoints
```

For only the controlled process-interruption check:

```powershell
npm.cmd test -- tests/architecture-workflow.test.ts -t 'restarts a fresh process'
```

The test exits a child without cleanup after the Auditor checkpoint is on disk, then starts a fresh process that recovers the existing job with no new submission. The transport is a local test double; the agents, tool calls, checkpoint saver, SDK resume, SQLite job record and Omega memory are real. This is separate from the live provider receipt.
