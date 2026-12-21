# Steps 9–10: SonarQube evidence and the six-hour shift

Review the accelerated smoke results before launching a qualification shift. The runner is **read-only**: it watches authorized branch heads, pins each observed commit, runs the existing durable architecture workflow, and records plans and blocked maintenance drafts. It does not invoke Tirion, execute generated code, modify a repository, create tickets or run a Sonar analysis. A skipped intermediate commit between polls is not represented as analyzed.

## Configuration and local smoke

Use Node.js 22.18+ and a trusted native Git binary for local Git repositories. Use the ignored root `.env` or your approved runtime secret injection for `GEMINI_API_KEY` and optional `SONAR_TOKEN`. Never put credentials in a command line, the Task Scheduler arguments, or Git. This SonarQube Cloud adapter is EU-only and reads the fixed `sonarcloud.io` origin using bearer auth and no redirects. A token needs Browse access for the configured target projects. Configure only repositories, branches and model disclosure you have approved.

```powershell
# From the ArchPilot root. These smoke tests use test doubles for external APIs.
node node_modules/vitest/vitest.mjs run tests/shift.test.ts tests/sonar.test.ts

# Example only: replace the slug, alias, project key and branch with approved values.
$env:ARCHPILOT_APPROVED_REPOSITORIES = '{"shop":{"kind":"github","slug":"OWNER/REPOSITORY"}}'
$env:ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES = 'shop'
$env:ARCHPILOT_SHIFT_BRANCHES = '{"shop":"main"}'
$env:ARCHPILOT_SONAR_TARGETS = '{"shop":{"project":"organization_target","branch":"main"}}'
$env:ARCHPILOT_SHIFT_HOURS = '6'
$env:ARCHPILOT_SHIFT_POLL_SECONDS = '300'
$env:ARCHPILOT_SHIFT_MAX_JOBS = '8'
$env:ARCHPILOT_SHIFT_HEAD_RETRIES = '3'
$env:ARCHPILOT_WORKFLOW_MODEL_REQUESTS = '8'
$env:ARCHPILOT_WORKFLOW_RUNS_DIR = Join-Path (Get-Location) 'runs\nightly-private'
```

If using a local source, set `ARCHPILOT_REPOSITORY_GIT_EXECUTABLE` to `(Get-Command git -CommandType Application).Source` and configure the existing `{ "kind": "local", "path": "<absolute-path>" }` binding. Keep the runs directory outside all source checkouts and restrict its filesystem permissions to the operator. Keep the same approved configuration and runs directory on restart. A changed approval/configuration fails closed when resuming. The default 8 jobs × 8 provider requests bounds the shift to 64 model requests, including retries; configure the limits explicitly to match your quota. Head lookups retry at later polls, up to a consecutive failure limit per branch. Terminal provider failures stay recorded instead of being silently resubmitted. An unchanged commit is not requeued, including on the next night. Finding and plan totals are deduplicated across a shift; per-commit reports still show recurring findings for context.

## Start, monitor, stop, resume

Run these only **after** reviewing the smoke tests. The first start claims the daily Omega epoch; a second start that day will not create another epoch. At most one process owns the active shift. The default and minimum window are six real wall-clock hours; a paused host does not gain extra time automatically. Keep the machine awake for qualification. The report records real timestamps and pause/recovery events, so a gap is visible.

```powershell
# Start (foreground); leave the terminal running.
node --env-file-if-exists=.env --import tsx scripts/shift.ts start --approve-read-only-shift

# From a second PowerShell with the same environment (or shared ignored .env).
node --env-file-if-exists=.env --import tsx scripts/shift.ts status
node --env-file-if-exists=.env --import tsx scripts/shift.ts report

# Stop gracefully: press Ctrl+C once in the foreground terminal and wait for it to exit.
# Continue the same epoch, idempotency ledger and Omega checkpoint (not a fresh six-hour window).
node --env-file-if-exists=.env --import tsx scripts/shift.ts resume --approve-read-only-shift

# Sanitized aggregate summary; manually review before publication.
node --env-file-if-exists=.env --import tsx scripts/shift.ts public-summary
```

The final report is persisted in `shifts.sqlite` at shift end. The private `report` command also works during a shift and joins durable workflow status, provider attempts, agent activity, proposals and exact-revision verification evidence. In PowerShell 5.1, pipe report output to `Out-File -Encoding utf8` if saving it manually. Keep the raw report private.

The supported Omega SDK `runDueOmegaDurableTaskSchedules` decides when an epoch is due and passes an idempotency key to the durable queue, following [cookbook 41](https://docs.futureagi.com/docs/omega/cookbook/41-nightly-scheduled-agent/). Windows Task Scheduler can wake the runner each evening. Register only after review; save non-credential environment and approved secrets to the ignored `.env` or the task account's approved secret injection first. For a host set to IST, `23:00` below means 23:00 IST. On a different host use its intended local start time. The Omega guard admits at most one epoch per UTC calendar day.

```powershell
$root = (Get-Location).Path
$node = (Get-Command node -CommandType Application).Source
$action = New-ScheduledTaskAction -Execute $node -WorkingDirectory $root -Argument '--env-file-if-exists=.env --import tsx scripts/shift.ts start --approve-read-only-shift'
$trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(23))
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 27)
Register-ScheduledTask -TaskName 'ArchPilot Night Shift' -Action $action -Trigger $trigger -Settings $settings
Get-ScheduledTaskInfo -TaskName 'ArchPilot Night Shift'
# Disable future launches. For a currently running scheduled task, prefer leaving it to finish.
Disable-ScheduledTask -TaskName 'ArchPilot Night Shift'
# If it must stop immediately, this can kill it; resume then uses its durable checkpoint.
Stop-ScheduledTask -TaskName 'ArchPilot Night Shift'
```

## SonarQube verification

The [SonarQube Cloud Web API](https://docs.sonarsource.com/sonarqube-cloud/appendices/web-api) is read-only in this integration. The reader brackets current-branch maintainability metrics and unresolved code-smell issues with analysis lookups and fetches the gate by analysis ID. It fails closed unless the latest analysis identifies the exact pinned SHA and remains unchanged across the reads. Missing revision/analysis, auth failure, rate limiting, and unavailable results are explicit. A failing baseline gate informs the agents but does not itself prove an architecture finding; a passing baseline gate is not a candidate receipt. ArchPilot’s own project gate is separate and cannot be configured as target evidence. Use a real **analyzed** ArchPilot commit, not the SHA of an uncommitted working tree:

```powershell
$sha = git rev-parse HEAD  # replace if SonarQube analyzed a different commit
node --env-file-if-exists=.env --import tsx scripts/check-sonar.ts $sha main
```

No candidate patch is reported as SonarQube-verified. Only sanitized categorical/numeric target baseline evidence goes to Gemini; the report retains project and analysis identifiers locally. The implementation never changes quality gates or Sonar settings.

## Live evidence and public submission

- The SonarQube MCP connection returned ArchPilot `main` gate `OK`, maintainability rating `1.0`, technical debt `0`, `0` code smells and `0` open/confirmed maintainability issues. This was an actual branch read, **not** the application's token-based, revision-bound check, and not evidence for an uncommitted workspace or candidate patch. No `SONAR_TOKEN` was available to the CLI during verification.
- The genuine synthetic workflow command stopped at `AUTH_UNAVAILABLE` before dispatch. There is no live Tirion or generated-code receipt. Use a separate, reviewed home with a supported provider key, entered via `tirion auth set -- <profile>` in the operator's terminal; see [the Step 8 worker guide](tirion-refactoring.md). Do not copy personal OAuth.
- Safe for a reviewed public submission: `public-summary` output containing the actual mode, timestamps, duration, counters, and aggregate recovery count, plus deliberately sanitized diagnostic status or a receipt digest. Label the automated smoke separately: it uses real elapsed seconds and native Omega execution with external APIs replaced by test doubles. Do not claim a six-hour run from the smoke.
- Keep `.env`, SQLite stores, job reports, raw provider/agent logs, source snippets, candidate edits, private aliases and paths, analysis/session IDs, and raw trace files private. Never publish raw `status` or `report` output without explicit review and redaction.
