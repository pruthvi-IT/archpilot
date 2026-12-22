import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { httpStatus, relayFailureCode } from "./docker-worker/diagnostics.js";
import type { TirionConfig } from "./config.js";

const execute = promisify(execFile);
const maxOutputBytes = 256 * 1024;
const schema = JSON.stringify({ type: "object", properties: { status: { type: "string", enum: ["ok"] } },
  required: ["status"], additionalProperties: false });
const platformEnv = ["SystemRoot", "WINDIR"];
export const workerGeminiSecret = "ARCHPILOT_TIRION_GEMINI_API_KEY";
// A fixed native service and a fresh home prevent a caller's provider endpoint, hooks,
// proxies or personal sign-in from receiving the worker credential.
const workerSettings = `[provider_profiles.archpilot-google]
service = "google"
authentication = { primary = { source = "environment", name = "${workerGeminiSecret}" } }
request_max_retries = 0

[model_profiles.archpilot-worker]
provider_profile = "archpilot-google"
base_model = "gemini-3.5-flash-lite"

[roles]
build = "archpilot-worker"
ask = "archpilot-worker"
`;

type WorkerCode = "NOT_CONFIGURED" | "ISOLATION_UNVERIFIED" | "START_FAILED" | "TIMED_OUT" |
  "OUTPUT_LIMIT" | "CLI_CONTRACT_REJECTED" | "PERMISSION_DENIED" | "PROVIDER_UNREACHABLE" |
  "AUTH_UNAVAILABLE" | "PROVIDER_QUOTA" | "PROVIDER_FAILED" | "MODEL_BUDGET" | "PROCESS_FAILED" | "SANDBOX_UNAVAILABLE" |
  "RUN_FAILED" | "INVALID_RESULT" | "DOCKER_WORKER_NO_RECEIPT" | DockerWorkerCode;

const dockerWorkerCodes = ["PERMISSION_DENIED", "INVALID_RESULT", "TIRION_INCOMPLETE", "TIRION_BUDGET_CAP",
  "PROVIDER_UNREACHABLE", "TIRION_REPORTED_FAILURE", "TIRION_CANCELLED", "TIMED_OUT", "CLI_CONTRACT_REJECTED",
  "START_FAILED", "OUTPUT_LIMIT", "TIRION_PROCESS_FAILED", "MODEL_RELAY_FAILED", "SYNTHETIC_DIFF_MISMATCH",
  "WORKER_STARTUP_OR_CONTAINMENT"] as const;
type DockerWorkerCode = typeof dockerWorkerCodes[number];
type RelayCode = typeof import("./docker-worker/diagnostics.js").relayFailureCodes[number];

const nativeClassifications = ["connection_lost", "cancelled", "budget_cap", "permission_fail", "structured_output_invalid", "failure"] as const;
const nativeStopReasons = ["end_turn", "tool_use", "max_tokens", "refusal"] as const;
type NativeDiagnostic = {
  exitClassification?: typeof nativeClassifications[number]; stopReason?: typeof nativeStopReasons[number];
  exitCode?: number; modelSteps?: number;
  sandboxReason?: "required_unavailable" | "helper_missing" | "helper_unverified" | "host_tier_unavailable" | "root_controls" | "state_busy" | "account_controls";
};

export class WorkerError extends Error {
  constructor(readonly code: WorkerCode, readonly relayCode?: RelayCode, readonly upstreamStatus?: number,
      readonly diagnostic?: NativeDiagnostic) {
    super(`Tirion worker: ${code}`);
  }
}

function dockerFailure(stdout: unknown) {
  if (typeof stdout !== "string" || Buffer.byteLength(stdout) > maxOutputBytes) return;
  let receipt: unknown;
  try { receipt = JSON.parse(stdout); } catch { return; }
  if (!record(receipt)) return;
  const code = dockerWorkerCodes.find(value => value === receipt.workerCode);
  if (code) return new WorkerError(code, relayFailureCode(receipt.relayCode) ? receipt.relayCode : undefined,
    typeof receipt.upstreamStatus === "number" ? httpStatus(receipt.upstreamStatus) : undefined);
}

function nativeFailure(failure: { code?: unknown; stdout?: unknown; stderr?: unknown } | null) {
  let parsed: unknown;
  if (typeof failure?.stdout === "string" && Buffer.byteLength(failure.stdout) <= maxOutputBytes) {
    try { parsed = JSON.parse(failure.stdout); } catch { /* The raw result is not public. */ }
  }
  const envelope = record(parsed) ? parsed : undefined;
  const exitClassification = nativeClassifications.find(value => value === envelope?.exit_classification);
  const stopReason = nativeStopReasons.find(value => value === envelope?.stop_reason);
  const exitCode = typeof failure?.code === "number" && Number.isInteger(failure.code) && failure.code >= 0 && failure.code <= 255 ? failure.code : undefined;
  const steps = envelope?.model_steps;
  const modelSteps = typeof steps === "number" && Number.isInteger(steps) && steps >= 0 && steps <= 100 ? steps : undefined;
  const diagnostics = [envelope?.error, failure?.stderr].filter((item): item is string => typeof item === "string").join("\n");
  const sandboxReason: NativeDiagnostic["sandboxReason"] =
    /sandbox helper could not be verified/i.test(diagnostics) ? "helper_unverified" :
    /tirion-sandbox-spawner\.exe[^\r\n]{0,120}(?:not found|missing)/i.test(diagnostics) ? "helper_missing" :
    /(?:process container (?:needs|is unavailable)|cannot initialize on this host)/i.test(diagnostics) ? "host_tier_unavailable" :
    /sandbox (?:refused an unverified root|could not establish its required root controls)/i.test(diagnostics) ? "root_controls" :
    /sandbox state is in use by another process/i.test(diagnostics) ? "state_busy" :
    /required shell sandbox (?:is )?unavailable/i.test(diagnostics) ? "required_unavailable" :
    modelSteps === 0 && /\bsandbox\b/i.test(diagnostics) && /\banother account\b/i.test(diagnostics) &&
      /\baccount controls\b/i.test(diagnostics) ? "account_controls" : undefined;
  const diagnostic = { exitCode, exitClassification, stopReason, modelSteps, sandboxReason };
  const report = (code: WorkerCode) => new WorkerError(code, undefined, undefined, diagnostic);
  if (sandboxReason) return report("SANDBOX_UNAVAILABLE");
  if (exitClassification === "permission_fail" || envelope?.sandbox_degraded === true) return report("PERMISSION_DENIED");
  if (exitClassification === "structured_output_invalid" || envelope?.structured_output_error) return report("INVALID_RESULT");
  if (exitClassification === "budget_cap") return report("MODEL_BUDGET");
  if (exitCode === 2) return report("CLI_CONTRACT_REJECTED");
  if (/\b(?:credential store|not signed in|authentication required|missing credentials)\b/i.test(diagnostics)) return report("AUTH_UNAVAILABLE");
  if (/\b(?:RESOURCE_EXHAUSTED|HTTP(?: status)? 429|rate limit(?:ed| exceeded)?|quota exceeded)\b/i.test(diagnostics)) return report("PROVIDER_QUOTA");
  if (exitClassification === "connection_lost" || exitCode === 75) return report("PROVIDER_UNREACHABLE");
  if (/\b(?:provider (?:error|request failed|refusal)|HTTP(?: status)? [45]\d{2})\b/i.test(diagnostics)) return report("PROVIDER_FAILED");
  return report(envelope ? "RUN_FAILED" : "PROCESS_FAILED");
}

type RunOptions = { cwd: string; env: NodeJS.ProcessEnv; timeout: number; input?: string; signal?: AbortSignal };
export type WorkerRunner = (executable: string, args: string[], options: RunOptions) => Promise<{ stdout: string }>;

export const runWorkerProcess: WorkerRunner = async (executable, args, options) => {
  try {
    const { input, ...settings } = options;
    const running = execute(executable, args, { ...settings, shell: false, windowsHide: true,
      maxBuffer: maxOutputBytes, encoding: "utf8" });
    if (input !== undefined) {
      running.child.stdin?.on("error", () => { /* The process result is authoritative. */ });
      running.child.stdin?.end(input, "utf8");
    }
    return await running;
  } catch (error) {
    const failure = error as { code?: unknown; killed?: unknown; stdout?: unknown; stderr?: unknown } | null;
    if (failure?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new WorkerError("OUTPUT_LIMIT");
    if (failure?.killed === true) throw new WorkerError("TIMED_OUT");
    const receipt = args.includes("compose") ? dockerFailure(failure?.stdout) : undefined;
    if (receipt) throw receipt;
    if (failure?.code === 143) throw new WorkerError("TIMED_OUT");
    if (failure?.code === "ENOENT" || failure?.code === "EACCES") throw new WorkerError("START_FAILED");
    // execFile errors can contain raw provider output and credentials. Publish only fixed codes.
    throw nativeFailure(failure);
  }
};

export async function runTirionWorker(config: TirionConfig, intent: "probe" | "modify" = "probe",
    run: WorkerRunner = runWorkerProcess, env = process.env) {
  return verifyResult(await launch(config, intent, run, env));
}

export async function runTirionProposal(config: TirionConfig, request: { input: string; schema: string; signal: AbortSignal },
    run: WorkerRunner = runWorkerProcess, env = process.env) {
  if (!config.workerHome && !env[workerGeminiSecret]) throw new WorkerError("AUTH_UNAVAILABLE");
  if (!config.executable) throw new WorkerError("NOT_CONFIGURED");
  if (Buffer.byteLength(request.input) > 14_000 || Buffer.byteLength(request.schema) > 8_000) throw new WorkerError("OUTPUT_LIMIT");
  request.signal.throwIfAborted();
  const result = resultEnvelope(await launch({ ...config, dockerExecutable: undefined }, "probe", run, env, request));
  if (typeof result.session_id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(result.session_id)) throw new WorkerError("INVALID_RESULT");
  const digest = createHash("sha256").update(result.session_id).digest("hex").slice(0, 16);
  return { output: result.structured_output, receipt: { digest, transport: "native_cli", modelSteps: 1, repositoryAccess: "none" } } as const;
}

async function launch(config: TirionConfig, intent: "probe" | "modify", run: WorkerRunner, env: NodeJS.ProcessEnv,
    request?: { input: string; schema: string; signal: AbortSignal }) {
  // No modification path exists until independently verified containment is available.
  if (intent !== "probe") throw new WorkerError("ISOLATION_UNVERIFIED");
  const binary = config.dockerExecutable ?? config.executable;
  if (!binary) throw new WorkerError("NOT_CONFIGURED");
  if (!isAbsolute(binary) || !Number.isInteger(config.timeoutSeconds) ||
      config.timeoutSeconds < 5 || config.timeoutSeconds > 120) throw new WorkerError("START_FAILED");

  let executable: string;
  let cwd: string;
  try {
    executable = await realpath(binary);
    if (!(await stat(executable)).isFile() || (process.platform === "win32" && !/\.exe$/i.test(executable))) {
      throw new WorkerError("START_FAILED");
    }
    const tempRoot = await realpath(tmpdir());
    await verifyWorkspaceFree(tempRoot);
    cwd = await mkdtemp(join(tempRoot, "archpilot-tirion-"));
  } catch (error) {
    if (error instanceof WorkerError) throw error;
    throw new WorkerError("START_FAILED");
  }
  try {
    if (config.dockerExecutable) return await dockerProbe(executable, cwd, config.timeoutSeconds, run, env);
    const key = env[workerGeminiSecret] || undefined;
    if (key !== undefined && !/^[\x21-\x7e]{1,512}$/.test(key)) throw new WorkerError("AUTH_UNAVAILABLE");
    // An externally provisioned profile remains supported when no scoped worker key is supplied.
    const workerHome = !key && config.workerHome ? await resolveWorkerHome(config.workerHome, env) : join(cwd, "tirion-home");
    const childEnv: NodeJS.ProcessEnv = { TEMP: cwd, TMP: cwd, TMPDIR: cwd,
      HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TIRION_HOME: workerHome };
    if (key) {
      const directory = join(workerHome, "config");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const settings = join(directory, "user-settings.toml");
      await writeFile(settings, workerSettings, { flag: "wx", mode: 0o600 });
      childEnv.TIRION_SETTINGS_PATH = settings;
      childEnv[workerGeminiSecret] = key;
    }
    for (const name of platformEnv) {
      const value = env[name];
      if (value !== undefined) childEnv[name] = value;
    }
    const { stdout } = await run(executable, [
      "--mode", "ask", "--access", "manual", "--shell-sandbox", "required", "--deny-tool", "*",
      "--no-subagents", "--no-memory-auto-save", "--ephemeral", "--quiet", "--prompt-permission-mode", "fail-on-ask",
      "--max-model-requests", "1",
      "--timeout", String(config.timeoutSeconds),
      "--format", "result-json", "--output-schema", request?.schema ?? schema, "--output-schema-retries", "0",
      "--prompt", request ? "-" : 'Connectivity probe only. Do not use any tools. Reply with {"status":"ok"}.'
    ], { cwd, env: childEnv, timeout: (config.timeoutSeconds + 2) * 1000,
      ...(request && { input: request.input, signal: request.signal }) });
    return stdout;
  } catch (error) {
    if (error instanceof WorkerError) throw error;
    throw new WorkerError("RUN_FAILED");
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function dockerProbe(executable: string, cwd: string, seconds: number, run: WorkerRunner, env: NodeJS.ProcessEnv) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const container = `archpilot-tirion-${randomUUID()}`;
  const host = process.platform === "win32" ? "npipe:////./pipe/dockerDesktopLinuxEngine" : "unix:///var/run/docker.sock";
  const docker = ["--config", cwd, "--host", host];
  const envFile = join(cwd, "compose.env");
  await writeFile(envFile, "", { flag: "wx", mode: 0o600 });
  const compose = [...docker, "compose", "--project-name", "archpilot-tirion", "--project-directory", root,
    "--env-file", envFile, "-f", join(root, "compose.tirion.yml")];
  // Docker receives no caller context, proxy, credential or Compose selection variables.
  const childEnv: NodeJS.ProcessEnv = { TEMP: cwd, TMP: cwd, TMPDIR: cwd };
  for (const name of [...platformEnv, "ProgramFiles", "ProgramData"]) {
    if (env[name] !== undefined) childEnv[name] = env[name];
  }
  try {
    const { stdout } = await run(executable, [...compose, "run", "--rm", "--no-deps", "--pull", "never", "-T",
      "--name", container, "worker", "probe", String(seconds)], { cwd, env: childEnv, timeout: (seconds + 10) * 1000 });
    // Validate here as well, so an invalid Docker reply triggers attempt-specific cleanup.
    verifyResult(stdout);
    return stdout;
  } catch (error) {
    // A killed client is not evidence of a stopped container. Remove only this attempt; the
    // container also has its own deadline, no restart policy, and Docker --rm on exit.
    await run(executable, [...docker, "rm", "-f", container], { cwd, env: childEnv, timeout: 3000 }).catch(() => undefined);
    if (!(error instanceof WorkerError) || error.code === "RUN_FAILED" || error.code === "PROCESS_FAILED") throw new WorkerError("DOCKER_WORKER_NO_RECEIPT");
    throw error;
  }
}

async function resolveWorkerHome(path: string, env: NodeJS.ProcessEnv) {
  if (!isAbsolute(path)) throw new WorkerError("ISOLATION_UNVERIFIED");
  const home = await realpath(path).catch(() => { throw new WorkerError("ISOLATION_UNVERIFIED"); });
  if (!(await stat(home)).isDirectory()) throw new WorkerError("ISOLATION_UNVERIFIED");
  const profiles = [homedir(), env.USERPROFILE, env.HOME].filter((value): value is string => !!value);
  const appData = [env.LOCALAPPDATA, env.APPDATA].filter((value): value is string => !!value);
  const personalTirion = [...profiles.flatMap(profile => [join(profile, ".tirion"),
    join(profile, "AppData", "Local", "Tirion")]), ...appData.map(profile => join(profile, "Tirion")),
    ...(env.TIRION_HOME ? [env.TIRION_HOME] : [])];
  for (const profile of profiles) {
    if (within(home, await realpath(profile).catch(() => resolve(profile)))) throw new WorkerError("ISOLATION_UNVERIFIED");
  }
  for (const profile of personalTirion) {
    const canonical = await realpath(profile).catch(() => resolve(profile));
    if (within(home, canonical) || within(canonical, home)) throw new WorkerError("ISOLATION_UNVERIFIED");
  }
  await verifyWorkspaceFree(home);
  return home;
}

function within(root: string, path: string) {
  const fromRoot = relative(root, path);
  return fromRoot === "" || (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`));
}

async function verifyWorkspaceFree(root: string) {
  for (let dir = root; ; dir = dirname(dir)) {
    for (const marker of [".git", "tirion-settings.toml"]) {
      try { await lstat(join(dir, marker)); } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        throw new WorkerError("ISOLATION_UNVERIFIED");
      }
      throw new WorkerError("ISOLATION_UNVERIFIED");
    }
    if (dirname(dir) === dir) return;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resultEnvelope(stdout: string) {
  if (Buffer.byteLength(stdout) > maxOutputBytes) throw new WorkerError("OUTPUT_LIMIT");
  let envelope: unknown;
  try { envelope = JSON.parse(stdout); } catch { throw new WorkerError("INVALID_RESULT"); }
  if (record(envelope) && envelope.exit_classification === "permission_fail") {
    throw new WorkerError("PERMISSION_DENIED");
  }
  if (!record(envelope) || envelope.schema_version !== 1 || envelope.exit_code !== 0 ||
      envelope.exit_classification !== "success" || envelope.structured_output_error ||
      envelope.approval_bypass || envelope.sandbox_degraded || envelope.model_steps !== 1 ||
      !record(envelope.structured_output)) throw new WorkerError("INVALID_RESULT");
  return envelope as typeof envelope & { structured_output: Record<string, unknown> };
}

function verifyResult(stdout: string) {
  const { structured_output: output } = resultEnvelope(stdout);
  if (Object.keys(output).length !== 1 || output.status !== "ok") throw new WorkerError("INVALID_RESULT");
  // Credential redaction by projection: not even free-form text or session IDs leave the adapter.
  return { status: "verified", repositoryWrites: "blocked" } as const;
}
