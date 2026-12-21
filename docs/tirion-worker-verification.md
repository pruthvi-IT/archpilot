# Step 4.1: Tirion worker verification

**Repository writes are blocked.** `runTirionWorker` rejects `modify` before it resolves an executable, creates a working directory, or starts a process. The SDK diagnostic can invoke only the fixed, tool-free connectivity probe. It is not a general-purpose task executor and never launches from the real checkout.

For an authenticated probe, provision a dedicated Tirion profile with a narrowly scoped worker identity using Tirion's documented authentication flow. The default is a fresh home without that identity. Review the dedicated profile before using it: no enabled MCP servers, hooks, plugins, or inherited skills that can run commands, no secret values in settings, and no links to personal state. Set `[hooks] enabled = false` in that profile. The empty `--mcp-config` and `--hooks-config` options do not clear existing settings, so the adapter does not rely on them. A separate profile reduces state and credential exposure but is not an OS sandbox.

## Isolation assessment

| Candidate | Observation | Decision |
| --- | --- | --- |
| Native Windows Tirion | Tirion `0.5.0.983+a793bae22837` was available. `tirion doctor --only sandbox` reported MXC with writes, protected reads and network isolated, and warned that the diagnostic was run from an enclosing shell sandbox and omits distorted checks. Tirion documents that MXC's read protection applies to paths it masks and that `--shell-sandbox required` gates shell commands. This is not a whole-worker, workspace-only filesystem boundary for every tool or a measured denial for a sibling canary. | Keep writes blocked. Do not fall back to the restricted token alone, which leaves reads and network open. |
| Docker Desktop Linux | The operator independently verified the WSL2 engine (29.9.3). The development session's `docker version` received `permission denied` on `npipe:////./pipe/dockerDesktopLinuxEngine`. No worker container was launched. Tirion's bundled docs describe Linux CLI builds and the required Linux shell sandbox; they do not establish an isolated, authenticated Docker worker deployment for this checkout. | No Docker socket grant or mount. Do not substitute engine availability or Omega's sandbox config for testing the actual worker. |

The disposable test fixture is a real temporary Git repository with synthetic `answer.ts` and a canary in its parent; both are removed after the test. The automated test verifies the **adapter gate** (no worker is started and both files remain unchanged), not OS-level denial. A live authorized edit and live outside-workspace read/write denial have not been demonstrated. Permission failure classification is tested using a child process that emits the documented result classification; it is not a live Tirion approval-denial event.

To qualify a write-capable launch, prepare and verify the exact worker configuration, not a separate shell or worktree. Use only a disposable source mount or image and a separate, non-secret outside canary. A Docker candidate needs a pinned Linux CLI/image, an unprivileged non-root user, a read-only image with narrowly scoped writable paths, and a required inner sandbox that works without privileged flags. The orchestrator must keep the engine socket, real checkout, home and host credentials out of the worker. Use narrowly scoped test identity and controlled provider egress rather than copying a host credential store, and verify that the worker's tools cannot access that identity. First verify the allowed exact diff (for example, `answer.ts` from `41` to `42`). Then require independent evidence of denied outside reads and writes, unchanged canary contents on the supervising side, denied unapproved network and operations, and no remaining worker descendants after timeout. Treat an unattempted operation, a model claim, or a successful tool-free run as no evidence of a denial. Repeat after version or policy changes before considering write enablement.

## Execution evidence

The live Omega SDK run used Gemini to invoke the fixed Tirion tool. The adapter attempted the native launch with a fresh unauthenticated Tirion home. It returned the following sanitized failure; there was no successful model result or verified Tirion trace. `RUN_FAILED` is a generic worker failure, not proof of a particular authentication or provider error. The successful standalone personal-profile probe is separate operator evidence and was not substituted for this run.

```json
{"integration":"omega-tirion","status":"failed","code":"RUN_FAILED","repositoryWrites":"blocked","isolation":"not_verified"}
```

Offline tests use the real Omega SDK tool loop with fixture provider responses, and controlled child processes for timeout and failure classification. Type checking, 61 tests and the coverage run passed (84.48% lines); npm audit reported zero vulnerabilities. The scoped Tirion credential scan found no actionable findings and did not select `.env`. No release, remote quality-gate verdict, or successful isolation evidence was recorded.

## Future crash recovery

The connectivity probe uses `--ephemeral`, which conflicts with `--session-id`, `--resume`, and `--continue`. Its `result-json` session ID and raw result are not published, and no Tirion recovery state is created by this integration. The Omega trace ID in a successful diagnostic is not a Tirion session ID.

For a future isolated persistent worker, the supervisor should journal an opaque, unique Tirion ID (not beginning with the reserved `sess_` prefix), job and attempt IDs, workspace identity, policy version, authorization and execution state **before** launch. Use `--session-id <id>` for the first launch and durable, private `--session-storage-dir` storage scoped to that worker. On recovery, first establish that the original worker is stopped, that the original workspace/policy still match, and whether a saved session and effects exist. Use `--session-id <id> --resume-existing` only for that verified session in the same workspace; it is not an existence check or exactly-once replay mechanism. Never use `--continue` or force cross-workspace resume. Reapply all permission and execution limits on each launch; a resumed conversation is not a renewed approval. Make future edits idempotent or reconcile the existing diff and stop for review when the state is ambiguous. No crash recovery is enabled here.

Contract references in Tirion's bundled help (revision `a793bae22837`): `automate/headless-details`, `automate/headless-internals`, `reference/cli`, `cli/exit-codes`, `sandbox/windows`, and `sandbox/overview`.
