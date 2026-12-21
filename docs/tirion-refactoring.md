# Step 8: Synthetic Tirion refactoring proposals

The existing Omega Strategist submits its Step 7 handoff first. Only for a separately authorized synthetic run, a native Omega tool node translates one supported finding into a pinned Tirion task. The Guardian still receives the Step 7 projection, not raw source, candidate code, or provider output. The regular backend cannot enable this worker simply by setting an API field or environment variable. Docker remains available for the existing diagnostic only; Step 8 does not change it.

## Scope and verification

- Supported signals: AP001/AP002 (forbidden layer dependencies), AP006 (concrete repository leakage), AP102 (possible business logic in a presentation component). AP102 stays advisory; its disappearance does not prove an architecture violation was fixed.
- The dedicated synthetic harness approves three named Dart files in a fresh fixture commit. Tirion runs in an empty working directory with `--deny-tool '*'`, required shell sandboxing, fail-on-ask, one model request, no subagents, and ephemeral storage. It receives bounded source over stdin, not command-line arguments. It needs an operator-provisioned, reviewed worker home separate from personal credentials and repository settings. Do not configure executable hooks, plugins, or external tools in that profile.
- A response may contain up to two alternatives or recommend no change. Edits are exact before/after text replacements in existing approved `.dart` files only. The host rejects stale commit or preimage, credential changes, unsafe paths, duplicate/ambiguous edits, binary/control bytes, and oversized changes before materializing them. Source and credential detection is conservative and not a general-purpose secret scanner; the worker is synthetic-only.
- The host materializes each valid alternative in a fresh disposable write layer over the immutable synthetic Git snapshot, rescans with the same policy, and removes the layer. It never checks out or writes the source repository. Candidates with new confirmed findings, incomplete coverage, or a still-present target are rejected. Ranking is deterministic: architecture impact, file count, changed fragment size, reported regression risk, then check count as a verification-effort proxy. Only the architecture rescan has run for an architecture-passing candidate; Dart analysis, behavior tests, and developer approval remain pending. No generated code is executed.
- Durable state records the worker outcome, validated alternatives, and sanitized receipts. A crash with unknown dispatch outcome is reported as interrupted without resending. A saved result is reused on resume. Local-only `GET /architecture-workflows/:jobId/proposals` exposes status, proposals and blocked drafts; the morning report also shows Guardian status and remaining checks. No API route applies a proposal.

This follows [Omega cookbook 52](https://docs.futureagi.com/docs/omega/cookbook/52-supervise-cli-subagents/) for keeping CLI worker admission, invocation, evidence and recovery separate. It uses Tirion's installed headless CLI (`tirion --help`, `tirion help headless`) behind the existing ArchPilot worker boundary, not a permissive local sandbox or an automated review-and-merge path.

## Run the live synthetic workflow

Prefer a separate worker credential in `ARCHPILOT_TIRION_GEMINI_API_KEY`, supplied through the operator's runtime environment or ignored `.env`. ArchPilot creates a new dedicated Tirion home for each native dispatch and selects the built-in Google provider with Tirion's [supported environment credential source](https://www.tirioncode.com/reference/models/credentials/). It never copies the secret into settings, arguments, or reports and does not forward `GEMINI_API_KEY`, `SONAR_TOKEN`, proxy overrides, or personal Tirion state. The generated home is removed after each call. `GEMINI_API_KEY` is still required for the separate Omega workflow, not for the native Tirion-only probe. Both live commands may incur cost.

An existing operator-provisioned `ARCHPILOT_TIRION_WORKER_HOME` remains supported when the scoped credential is unset. Do not copy a personal credential store into it. The read-only overnight shift does not need either worker authentication option.

```powershell
$env:ARCHPILOT_TIRION_EXECUTABLE = (Get-Command tirion -CommandType Application).Source
# Inject the dedicated ARCHPILOT_TIRION_GEMINI_API_KEY in this terminal or ignored .env first.
node --env-file-if-exists=.env --import tsx scripts/run-synthetic-refactoring.ts --approve-synthetic-tirion-probe
if ($LASTEXITCODE -ne 0) { throw 'Tirion probe failed; do not dispatch the refactoring workflow.' }
node --env-file-if-exists=.env --import tsx scripts/run-synthetic-refactoring.ts --approve-synthetic-gemini-and-tirion
```

The harness prints digests and bounded outcome/architecture data, not raw prompts, source, session identifiers, or credentials. A diagnostic failure is not a refactoring receipt. See [the recorded preflight result](tirion-refactoring-preflight.json) for this workspace's live blocker.
