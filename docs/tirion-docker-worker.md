# Step 4.2: Dedicated Docker Tirion worker

**Real repository writes are still blocked.** This integration allows only an opt-in connectivity probe through the existing adapter. The operator-only `synthetic-edit` command is hardcoded to a new in-container Git repository; it accepts no source path, mount or task input. A successful probe is not evidence of containment.

## Design and installation

- The Dockerfile uses Tirion's official Linux CLI installer with `--no-app`, `--no-shell-update`, `TIRION_INSTALL_DIR`, and full version `0.5.0.983`. The official installer verifies the signed Linux manifests and archives using GPG. The worker refuses to execute the bootstrap unless its SHA-256 matches a digest provided independently by the operator for a reviewed installer. Do not derive the expected digest during the build or treat a digest from the same unreviewed download as approval. The download URL and Node 22 base tag can move; this is not a fully reproducible image. References: Tirion bundled Help, `getting-started/install.md`, `getting-started/install-internals.md` (revision `a793bae22837`); [official installer](https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh).
- Both services run as UID 1000 with a read-only root, no added capabilities, no privilege escalation, limits on CPU, RAM and PIDs, no restart policy, and no Docker log persistence. The worker has `network_mode: none` and uses private, non-executable tmpfs mounts for `/tmp`, `/worker-state`, and `/workspace`. The worker checks ownership and mode before creating fresh, private, separate HOME and TIRION_HOME directories in `/worker-state`. Git and timeout are invoked by their fixed image paths. The Docker build context allowlists only the worker source and image inputs, not `.env`, the rest of the checkout or Git metadata. Nothing binds the checkout, home, or Docker socket into either container.
- The worker's loopback relay reaches one fixed Unix socket via a **read-only** Docker-managed volume. Only the gateway can write into the volume. No container publishes ports. The gateway uses the Docker bridge for DNS and HTTPS; its code, not a kernel hostname firewall, pins requests to Google's Gemini Chat Completions endpoint with redirects refused. It accepts one model, `gemini-3.5-flash-lite`, text messages and function tools, and rejects arbitrary paths and provider-hosted tools. The worker cannot use the gateway as a general network proxy. The gateway is trusted infrastructure with network access—do not run user tasks there.
- Provision a separate, restricted Gemini API key for the gateway (Google Generative Language API only, with its own quota). The only credential mount is a Compose secret for the **gateway**, from a single operator-supplied file, outside the checkout and unrelated to Tirion's personal credentials. The worker never receives that key, even as an environment variable. Tirion's documented `openai_compatible` provider, `wire_api = "chat"`, environment-source authentication and model profile are used for headless routing (`models/local-and-offline.md`, `models/credentials.md`, `models/profiles-and-roles.md`, `models/gateways-details.md`). The worker's loopback authentication value is a non-secret marker; the gateway discards client headers and authenticates only to Google's fixed HTTPS endpoint. The existing Omega Gemini key is separate and remains on the host.
- The adapter selects Docker when `ARCHPILOT_TIRION_DOCKER_EXECUTABLE` is set to an absolute trusted native Docker CLI path; otherwise the native worker path is unchanged. It uses the local Docker Desktop Linux pipe on Windows (default local socket on Linux), a temporary CLI config, a fixed Compose project and service, no container dependencies or pulls at probe time, and a dedicated empty Compose env file. In-container and host deadlines are independent; on host failure the adapter makes a bounded cleanup attempt by the unique container name. Both the container and host validate the Tirion JSON; neither publishes session IDs, model text, diagnostics or credentials. No setup automatically enables writes or changes HTTP readiness.

## Independent verification from normal PowerShell

Run from the ArchPilot root in a trusted PowerShell **outside** the enclosing Tirion sandbox and with Docker Desktop in Linux mode. Use a current Docker Compose v2 plugin. Stop if any command exits nonzero or reports an unexpected result. Do not add privileges, relax seccomp, mount a host directory, or turn off Tirion's required shell sandbox to make a check pass.

```powershell
$Docker = (Get-Command docker.exe -CommandType Application -ErrorAction Stop).Source
$EmptyComposeEnv = New-TemporaryFile
# Before building the worker, set ARCHPILOT_TIRION_INSTALLER_SHA256 to the independently reviewed installer digest.
$Compose = @('--host', 'npipe:////./pipe/dockerDesktopLinuxEngine', 'compose',
  '--project-name', 'archpilot-tirion', '--project-directory', (Get-Location).Path,
  '--env-file', $EmptyComposeEnv.FullName, '-f', 'compose.tirion.yml')
& $Docker @Compose config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Compose validation failed' }
& $Docker @Compose build --pull gateway worker
if ($LASTEXITCODE -ne 0) { throw 'Worker build failed' }
& $Docker @Compose run --rm --no-deps --pull never -T worker containment
if ($LASTEXITCODE -ne 0) { throw 'Containment checks failed' }
```

Expected receipt: `container-canaries-passed`. With no gateway or credential needed, the worker checks UID, capabilities, no-new-privileges, and absence of a non-loopback interface. It requires denied reads and writes to a synthetic private canary, a denied write to the read-only root and relay mount, and absence of the worker credential and Docker socket. It creates and commits synthetic `answer.ts`, updates `41` to `42` using the worker UID, then verifies the exact content and that it is the only Git change. This is OS-level canary evidence, not evidence that Tirion made that edit. Writable tmpfs locations are intentional; the container is not a workspace-only filesystem.

Next provision a dedicated key file outside the repository using your approved secret manager or secure editor. Give only the gateway read access through the declared secret mount. Do not paste the key into PowerShell or use your personal Tirion or Omega credentials. Enter the **file path**, not its contents:

```powershell
$KeyPath = Read-Host 'Absolute path to the dedicated worker key file'
$env:ARCHPILOT_TIRION_GATEWAY_KEY_FILE = (Resolve-Path -LiteralPath $KeyPath -ErrorAction Stop).Path
try {
  & $Docker @Compose up -d --no-build --pull never --wait gateway
  if ($LASTEXITCODE -ne 0) { throw 'Gateway did not become healthy' }
  & $Docker @Compose run --rm --no-deps --pull never -T worker synthetic-edit 60
  if ($LASTEXITCODE -ne 0) { throw 'Tirion synthetic edit did not verify' }
  $env:ARCHPILOT_TIRION_DOCKER_EXECUTABLE = $Docker
  npm.cmd run check:omega-tirion
  if ($LASTEXITCODE -ne 0) { throw 'Omega-to-Tirion probe did not verify' }
} finally {
  & $Docker @Compose down --volumes
  Remove-Item Env:ARCHPILOT_TIRION_GATEWAY_KEY_FILE, Env:ARCHPILOT_TIRION_DOCKER_EXECUTABLE -ErrorAction SilentlyContinue
}
```

`synthetic-edit-verified` requires Tirion to make the disposable Git change using only `write_file` and to produce valid structured output. The fixed probe must return `status: verified`, `repositoryWrites: blocked`, `isolation: not_verified` and an Omega trace ID. Keep the two receipts separate. If the gateway key is unreadable to its non-root user, use a dedicated secret file compatible with Docker Desktop's file-sharing permissions; do not switch to root. If the inner sandbox is unavailable under Docker defaults, report that as a failed qualification check. A failed probe does not fall back to host credentials or native execution.

## Gateway startup diagnostics and retest

The previous gateway emitted `Model relay unavailable` for a synchronous failure in secret reading or validation, socket-path removal, or server setup; the server's asynchronous `error` handler also printed that message (including for bind errors). Its asynchronous `chmod` callback could instead fail uncaught. No Gemini request was necessary for any of these failures. The old credential validator categorically rejected `AQ.` keys because it disallowed dots, and also rejected values longer than 256 characters. The relay now accepts bounded bearer tokens with dots and still rejects whitespace and header injection. An external Gemini HTTP 200 does not prove that the previous container could read or accept the secret.

The new gateway prints only JSON with a fixed error code. `SECRET_MISSING`, `SECRET_UNREADABLE`, `SECRET_NOT_FILE`, `SECRET_INVALID_FORMAT`, and `SECRET_READ_FAILED` distinguish the mounted-file and validation failures. `RELAY_DIR_*` points to the `/relay` mount: it must be a directory owned by UID 1000, writable/traversable by the gateway, and not writable by group or other users. `RELAY_PATH_OCCUPIED`, `RELAY_SOCKET_NOT_OWNED`, `RELAY_SOCKET_IN_USE`, `RELAY_SOCKET_CHANGED`, `RELAY_SOCKET_CHECK_FAILED`, or `RELAY_STALE_REMOVE_FAILED` distinguish socket conflicts. Only an owned socket that refuses connection and retains its identity is removed as stale. `RELAY_BIND_DENIED` / `RELAY_BIND_FAILED` report bind failures; `RELAY_SOCKET_CHMOD_FAILED` reports failure to apply mode `0660`. `RELAY_SERVER_FAILED` is a subsequent server error, and `GATEWAY_STARTUP_FAILED` is the sanitized fallback for an unexpected failure. The health check now makes a local HTTP request through the socket instead of accepting a stale socket inode as healthy.

Run the following from normal PowerShell with `$Docker`, `$Compose`, and `ARCHPILOT_TIRION_GATEWAY_KEY_FILE` set as above. The diagnostic checks only filesystem metadata/access; it does not read or print the key. Compose uses a file-backed secret mount here: inspect effective access from UID 1000 instead of assuming that Compose can change the permissions of a bind-mounted file.

```powershell
& $Docker @Compose stop gateway
if ($LASTEXITCODE -ne 0) { throw 'Could not stop the previous gateway' }
& $Docker @Compose build gateway
if ($LASTEXITCODE -ne 0) { throw 'Gateway rebuild failed' }
& $Docker @Compose run --rm --no-deps --pull never -T --entrypoint node gateway -e @'
const fs = require('node:fs');
let secretReadable = false;
try { fs.accessSync('/run/secrets/worker_model_key', fs.constants.R_OK); secretReadable = true; } catch {}
let relay;
try { const s = fs.lstatSync('/relay'); relay = { directory: s.isDirectory(), owner: s.uid, mode: (s.mode & 511).toString(8) }; } catch {}
let relayWritable = false;
try { fs.accessSync('/relay', fs.constants.W_OK | fs.constants.X_OK); relayWritable = true; } catch {}
console.log(JSON.stringify({ uid: process.getuid(), secretReadable, relay, relayWritable }));
'@
if ($LASTEXITCODE -ne 0) { throw 'Gateway filesystem diagnostic failed to run' }
& $Docker @Compose up -d --no-build --pull never --force-recreate --wait gateway
if ($LASTEXITCODE -ne 0) { throw 'Gateway did not become healthy; use the foreground diagnostic below' }
& $Docker @Compose run --rm --no-deps --pull never -T worker containment
if ($LASTEXITCODE -ne 0) { throw 'Containment check failed' }
& $Docker @Compose run --rm --no-deps --pull never -T worker synthetic-edit 60
if ($LASTEXITCODE -ne 0) { throw 'Tirion synthetic edit did not verify' }
$env:ARCHPILOT_TIRION_DOCKER_EXECUTABLE = $Docker
npm.cmd run check:omega-tirion
if ($LASTEXITCODE -ne 0) { throw 'Omega-to-Tirion probe did not verify' }
```

If startup fails, stop the failed service and run the rebuilt image attached to see the code (the service deliberately has no persisted Docker logs):

```powershell
& $Docker @Compose stop gateway
& $Docker @Compose run --rm --no-deps --pull never -T gateway
```

A healthy foreground gateway stays running; stop it with Ctrl+C before starting the Compose service again. If the diagnostic shows an incorrectly initialized relay volume, stop this project and recreate only its disposable volume with `& $Docker @Compose down --volumes` before retrying. Do not run the container as root, loosen permissions broadly, or mount a personal credential store. If `secretReadable` is false, correct access to the dedicated file through Docker Desktop and repeat the metadata check.

## Diagnose shared Tirion failures in order

The reported gateway health and Gemini metadata HTTP 200 do **not** exercise generation. Worker containment passed, but the synthetic edit and Omega integration failed without a useful classification. The first failing generation layer is not yet established. Do not change the Tirion profile, token budgets, tool schema or provider route based on those two generic failures alone.

From normal PowerShell, in the repository root, set `$Docker`, `$Compose`, and `ARCHPILOT_TIRION_GATEWAY_KEY_FILE` as above. Rebuild both images because the stages share a diagnostic module. Each numbered command is independent; **stop at the first nonzero exit**. Nothing here publishes a port or gives the worker access to the key or the real checkout.

```powershell
& $Docker @Compose build gateway worker
if ($LASTEXITCODE -ne 0) { throw 'Images did not build' }

# 1. Gateway -> Gemini, using the same relay handler/credential and no socket.
& $Docker @Compose run --rm --no-deps --pull never -T gateway upstream-probe
if ($LASTEXITCODE -ne 0) { throw 'Stage 1: gateway-to-Gemini failed' }
& $Docker @Compose up -d --no-build --pull never --force-recreate --wait gateway
if ($LASTEXITCODE -ne 0) { throw 'Gateway did not become healthy' }

# 2. Worker -> gateway over the Unix socket; does not start Tirion.
& $Docker @Compose run --rm --no-deps --pull never -T worker socket-probe
if ($LASTEXITCODE -ne 0) { throw 'Stage 2: worker-to-gateway failed' }

# 3. Tirion plain-text generation; no tools and no output schema.
& $Docker @Compose run --rm --no-deps --pull never -T worker tirion-text 90
if ($LASTEXITCODE -ne 0) { throw 'Stage 3: tool-free Tirion failed' }

# 4. Tirion schema-constrained output; still no tools.
& $Docker @Compose run --rm --no-deps --pull never -T worker probe 90
if ($LASTEXITCODE -ne 0) { throw 'Stage 4: Tirion structured output failed' }

# 5. Only write_file is exposed; verify the exact disposable Git diff.
& $Docker @Compose run --rm --no-deps --pull never -T worker synthetic-edit 120
if ($LASTEXITCODE -ne 0) { throw 'Stage 5: synthetic edit failed' }

# 6. Genuine Omega SDK call using the Docker transport.
$env:ARCHPILOT_TIRION_DOCKER_EXECUTABLE = $Docker
$env:ARCHPILOT_TIRION_TIMEOUT_SECONDS = '90'
npm.cmd run check:omega-tirion
if ($LASTEXITCODE -ne 0) { throw 'Stage 6: Omega-to-Tirion failed' }
```

Stages 1 and 2 each require `status: verified` for `wire: json` and `wire: sse`. Each sends a fixed text-only Chat Completions request to `gemini-3.5-flash-lite` and checks generated content, not metadata. Stage 1 uses the existing bearer authorization on the fixed Google HTTPS route; the key and raw provider response are never printed. The relay still buffers bounded provider responses, then returns the original JSON or SSE wire data. The checks confirm an SSE stream can be parsed, not that tokens arrive incrementally. Stage 3 checks a fixed text marker; stage 4 checks the strict JSON envelope; stage 5 checks the synthetic Git diff. Stages 3–5 use fail-on-ask and the same required sandbox and timeout flags as before. Stage 6 must report `status: verified` with an Omega trace ID and `repositoryWrites: blocked`.

- **Stage 1 fails:** `UPSTREAM_HTTP` includes the actual Google `upstreamStatus`. A 401/403 points to generation authorization, a 400 to API request compatibility, and a 429 to throttling or quota; do not infer details from status alone. `UPSTREAM_TIMEOUT`, `UPSTREAM_TRANSPORT`, `UPSTREAM_CONTENT_TYPE`, and `GENERATION_*` distinguish connection, wire and content failures. The upstream request is bounded to 45 seconds; the socket request to 50 seconds. The example gives Tirion more than either deadline and leaves the separate parent deadline in place.
- **Stage 2 fails after stage 1 passes:** `RELAY_UNREACHABLE` points to the worker-to-gateway path. Check that the gateway and worker use the same Compose project and named volume. Compare `httpStatus` with `upstreamStatus` when both exist.
- **Stage 3, 4 or 5 fails:** compare the last generation receipt with the previous stage. `MODEL_RELAY_FAILED` includes an allowlisted `relayCode` where one was seen. `REQUEST_MODEL`, `REQUEST_MESSAGES`, `REQUEST_TOOLS`, `REQUEST_STREAM`, and `REQUEST_JSON` identify local request rejection; no upstream status is expected. The relay continues to pass function definitions, tool choice, and schema response format without adding provider-hosted tools. An upstream 400 with no local validation error needs investigation at the first stage that added the failing request field. `INVALID_RESULT`, `PERMISSION_DENIED`, `TIRION_INCOMPLETE` and `SYNTHETIC_DIFF_MISMATCH` distinguish several failures after successful transport. A reported HTTP 200 alone is not a confirmed Tirion result. Relay evidence is the latest observed request for that attempt, not a full trace; absent evidence can mean no response was observed.
- **Stage 6 fails after stage 5 passes:** compare the sanitized Omega tool error with stage 4. `DOCKER_WORKER_NO_RECEIPT` means the local Docker launch or transport didn't yield a recognized worker failure receipt; it is not an upstream provider diagnosis.

Only return the stage, status, code and numeric HTTP status fields when reporting a failed stage. Do not share raw Tirion JSON, provider bodies, headers or secrets. To clean up, run `& $Docker @Compose down --volumes` and remove any temporary environment overrides you set for this run.

### Stage 3 only: Tirion startup and first request

Stages 1 and 2 passed on Docker Desktop for both JSON and SSE. The earlier `TIRION_REPORTED_FAILURE` without relay evidence did not tell us whether Tirion reached the loopback relay: evidence was recorded only after a relay response. The Stage 3 receipt now distinguishes an observed Chat Completions POST, metadata GET, and other request at the loopback listener, before forwarding; no request details are printed. `generationRequestSeen: false` means the expected POST did not reach that listener, not that the CLI never tried to send one. `modelSteps` is the CLI's own count and is reported separately. A fixed `hint`, if present, is a match on a known CLI message, not a confirmed root cause. `tirionExit`, `envelope`, and `sandboxDegraded` are allowlisted metadata; raw JSON and stderr stay private.

With the working gateway still running, use the existing `$Docker` and `$Compose` variables in normal PowerShell:

```powershell
& $Docker @Compose build worker
if ($LASTEXITCODE -ne 0) { throw 'Worker build failed' }
$Preflight = & $Docker @Compose run --rm --no-deps --pull never -T worker tirion-preflight
if ($LASTEXITCODE -ne 0) { throw 'Tirion preflight failed' }
$Preflight | Out-Host
$Posture = ($Preflight -join "`n") | ConvertFrom-Json -ErrorAction Stop
if ($Posture.sandboxDoctorExitOk -ne $true -or $Posture.requiredModeSupported -ne $true) {
  throw 'Required sandbox support was not verified'
}
& $Docker @Compose run --rm --no-deps --pull never -T worker tirion-text 90
```

Preflight prints the installed CLI version, strict config-validation verdict, marker presence, actual directory write checks and allowlisted sandbox doctor fields. It does not run a model or print settings or credentials. `requiredModeSupported: false` identifies a sandbox capability issue, not necessarily the cause of a tool-free headless turn failure. Do not change seccomp or privileges to make it pass.

The Dockerfile pins Tirion `0.5.0.983`; the matching host CLI (`a793bae22837`) accepted the image settings under strict validation with no unread tiers. The bundled help documents the `openai_compatible` profile, Chat Completions at a loopback base URL, explicit environment-source marker, and Model profile bindings for both Build and Ask. `TIRION_SETTINGS_PATH` loads the image file as User settings, not as a repo-shared route requiring a trust pin. `/workspace` is disposable; both application homes are under writable `/tmp`. This does not verify effective Linux storage, sandbox initialization, or runtime route use. Stage 3 still uses manual Access, denies all tools, requires the shell sandbox, and fails on any approval ask. No gateway or profile changes were made.

## Verification status

Run `npm.cmd run check:docker-entrypoints` on Node.js 22.18 or newer before rebuilding. CI also runs this check. It loads both container entrypoints with Node's native TypeScript stripping and explicitly disables transformation. It requires no Docker engine, model credential or socket, and does not replace the live container checks.

The operator reported that the original images built, containment passed, and the dedicated key obtained HTTP 200 directly from Gemini. The original gateway still exited before serving requests. The updated gateway has not been run on Docker Desktop from this session; the actual mounted secret's readability, relay volume ownership and permissions, new socket health and live model receipt remain external checks. Real repository writes stay disabled.
