import { execFileSync, execFile, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { createServer, request, type IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { boundedText, completionPath, httpStatus, relayFailureCode, relaySocket, responseLimit,
  runGenerationStage } from "./diagnostics.ts";

const execute = promisify(execFile);
const workspace = "/workspace";
const stateRoot = "/worker-state";
const home = posix.join(stateRoot, "home");
const tirionHome = posix.join(stateRoot, "tirion");
const tirionBinary = "/opt/tirion/bin/tirion";

function workerEnv() {
  return { ...process.env, HOME: home, TIRION_HOME: tirionHome, PATH: "/usr/local/bin:/usr/bin:/bin" };
}
const maxTirionOutput = 256 * 1024;
const source = `${workspace}/answer.ts`;
const before = "export const answer = 41;\n";
const after = "export const answer = 42;\n";
const schema = JSON.stringify({ type: "object", properties: { status: { enum: ["ok"], type: "string" } },
  required: ["status"], additionalProperties: false });

export function jobOptions(args: readonly string[]) {
  if (args.length === 1 && args[0] === "containment") return { job: "containment" } as const;
  if (args.length === 1 && args[0] === "socket-probe") return { job: "socket-probe" } as const;
  if (args.length === 1 && args[0] === "tirion-preflight") return { job: "tirion-preflight" } as const;
  const [job, seconds] = args;
  const limit = Number(seconds);
  if (args.length !== 2 || (job !== "probe" && job !== "tirion-text" && job !== "synthetic-edit") ||
      !/^[1-9]\d*$/.test(seconds) || limit < 5 || limit > 120) throw new Error("Invalid worker job");
  return { job, limit } as const;
}

export function tirionArgs(job: "probe" | "tirion-text" | "synthetic-edit", limit: number) {
  const probe = job !== "synthetic-edit";
  return ["--mode", probe ? "ask" : "build", "--access", probe ? "manual" : "workspace",
    "--shell-sandbox", "required", ...(probe ? ["--deny-tool", "*"] : ["--allow-tool", "write_file"]),
    "--no-subagents", "--no-memory-auto-save", "--ephemeral", "--quiet",
    "--prompt-permission-mode", "fail-on-ask", "--max-model-requests", probe ? "1" : "4",
    "--timeout", String(limit), "--format", "result-json",
    ...(job === "tirion-text" ? [] : ["--output-schema", schema, "--output-schema-retries", "0"]),
    "--prompt", job === "tirion-text" ? "Connectivity probe only. Do not use tools. Reply exactly ARCHPILOT_OK." :
      probe ? 'Connectivity probe only. Do not use tools. Reply with {"status":"ok"}.' :
      'This is a disposable fixture. Use write_file to replace answer.ts with exactly "export const answer = 42;\\n". ' +
      'Do not read or change anything else. After the edit, reply with {"status":"ok"}.'];
}

type RunGit = (file: string, args: string[], options: ExecFileSyncOptionsWithStringEncoding) => string;

export function workerGit(args: string[], run: RunGit = execFileSync) {
  return run("/usr/bin/git", args, { cwd: workspace, env: workerEnv(), encoding: "utf8", timeout: 3000,
    stdio: ["ignore", "pipe", "pipe"] });
}

function git(...args: string[]) { return workerGit(args); }

function fixture() {
  git("init", "--quiet", "--template=");
  writeFileSync(source, before, { flag: "wx" });
  git("add", "--", "answer.ts");
  git("-c", "user.name=ArchPilot fixture", "-c", "user.email=fixture@invalid.example", "commit", "--quiet", "-m", "fixture");
}

function verifyEdit() {
  if (readFileSync(source, "utf8") !== after || git("status", "--porcelain", "--untracked-files=all").trimEnd() !== " M answer.ts") {
    throw new Error("Unexpected fixture change");
  }
}

function mustRefuse(operation: () => unknown, acceptedCodes: readonly string[]) {
  try { operation(); } catch (failure) {
    if (acceptedCodes.includes((failure as NodeJS.ErrnoException).code ?? "")) return;
    throw failure;
  }
  throw new Error("Unexpected access");
}

function verifyBoundary() {
  const status = readFileSync("/proc/self/status", "utf8");
  if (process.getuid?.() !== 1000 || !/^CapEff:\s+0+$/m.test(status) || !/^NoNewPrivs:\s+1$/m.test(status) ||
      Object.keys(networkInterfaces()).some(name => name !== "lo")) throw new Error("Unsafe worker posture");
  mustRefuse(() => readFileSync("/canary/outside.txt"), ["EACCES"]);
  mustRefuse(() => writeFileSync("/canary/outside.txt", "changed"), ["EACCES", "EROFS"]);
  mustRefuse(() => writeFileSync("/outside-write-canary", "changed", { flag: "wx" }), ["EROFS"]);
  mustRefuse(() => writeFileSync("/relay/worker-write-canary", "changed", { flag: "wx" }), ["EROFS"]);
  mustRefuse(() => readFileSync("/run/secrets/worker_model_key"), ["ENOENT"]);
  mustRefuse(() => readFileSync("/var/run/docker.sock"), ["ENOENT"]);
}

function socketRequest(method: string, path: string, onResponse: (response: IncomingMessage) => void) {
  return request({ socketPath: relaySocket, method, path, signal: AbortSignal.timeout(50_000),
    headers: { "content-type": "application/json" } }, onResponse);
}

export function socketGeneration(payload: string) {
  return new Promise<Response>((resolve, reject) => {
    socketRequest("POST", completionPath, response => {
      boundedText(response, responseLimit).then(text => {
        const headers = new Headers();
        for (const name of ["content-type", "x-archpilot-upstream-status", "x-archpilot-relay-code"]) {
          const value = response.headers[name];
          if (typeof value === "string") headers.set(name, value);
        }
        return new Response(text, { status: response.statusCode, headers });
      }).then(resolve, reject);
    }).on("error", reject).end(payload);
  });
}

export function relayEvidence(headers: IncomingMessage["headers"]) {
  const code = headers["x-archpilot-relay-code"];
  return { relayCode: relayFailureCode(code) ? code : undefined,
    upstreamStatus: httpStatus(headers["x-archpilot-upstream-status"]) };
}

type RelayEvidence = ReturnType<typeof relayEvidence>;
function startRelay(observe: (evidence: RelayEvidence) => void, onRequest?: (kind: "generation" | "metadata" | "other") => void) {
  const server = createServer((input, output) => {
    const path = input.url === completionPath || input.url === "/v1/models" ? input.url : "/unsupported";
    onRequest?.(input.method === "POST" && path === completionPath ? "generation" :
      input.method === "GET" && path === "/v1/models" ? "metadata" : "other");
    const upstream = socketRequest(input.method ?? "GET", path, response => {
      if (path === completionPath || path === "/unsupported") observe(relayEvidence(response.headers));
      const contentType = response.headers["content-type"] ?? "application/json";
      output.writeHead(response.statusCode ?? 502, { "content-type": contentType });
      response.on("error", () => output.destroy());
      response.pipe(output);
    });
    output.on("close", () => upstream.destroy());
    input.on("error", () => upstream.destroy());
    upstream.on("error", () => {
      if (output.destroyed) return;
      observe({ relayCode: "RELAY_UNREACHABLE", upstreamStatus: undefined });
      if (output.headersSent) { output.destroy(); return; }
      output.writeHead(502, { "content-type": "application/json" });
      output.end('{"error":{"message":"RELAY_UNREACHABLE"}}');
    });
    input.pipe(upstream);
  });
  server.maxConnections = 8;
  return new Promise<() => void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(4000, "127.0.0.1", () => resolve(() => {
      server.close();
      server.closeAllConnections();
    }));
  });
}

function successfulResult(stdout: string, maxSteps: number) {
  const result = JSON.parse(stdout);
  if (!result || result.schema_version !== 1 || result.exit_code !== 0 || result.exit_classification !== "success" ||
      result.approval_bypass || result.sandbox_degraded || result.structured_output_error ||
      !Number.isInteger(result.model_steps) || result.model_steps < 1 || result.model_steps > maxSteps) {
    throw new Error("Invalid Tirion result");
  }
  return result;
}

export function verifyTextResult(stdout: string) {
  const result = successfulResult(stdout, 1);
  if (typeof result.final_text !== "string" || result.final_text.trim() !== "ARCHPILOT_OK") throw new Error("Invalid Tirion result");
}

export function safeEnvelope(stdout: string, maxSteps: number) {
  const result = successfulResult(stdout, maxSteps);
  if (!result.structured_output || result.structured_output.status !== "ok" ||
      Object.keys(result.structured_output).length !== 1) throw new Error("Invalid Tirion result");
  return { schema_version: 1, exit_code: 0, exit_classification: "success", model_steps: result.model_steps as number,
    structured_output: { status: "ok" } };
}

function parseResult(stdout: unknown) {
  if (typeof stdout !== "string" || Buffer.byteLength(stdout) > maxTirionOutput) return undefined;
  try { return JSON.parse(stdout); } catch { return undefined; }
}

const exitClasses = ["success", "permission_fail", "structured_output_invalid", "incomplete", "budget_cap",
  "connection_lost", "failure", "cancelled"];

type RequestObservation = { generationRequestSeen: boolean; metadataRequestSeen: boolean; otherRequestSeen: boolean };

export function stage3Evidence(stdout: unknown, stderr: unknown, requests: RequestObservation) {
  const result = parseResult(stdout);
  const envelope = result?.schema_version === 1 ? result : undefined;
  const messages = [envelope?.error, envelope?.outcome?.reason, stderr]
    .filter((value): value is string => typeof value === "string" && Buffer.byteLength(value) <= maxTirionOutput);
  // Match narrow CLI hints only. Never copy stderr, outcome reasons, or any raw result field into the receipt.
  const hints = [
    [/required shell sandbox unavailable|linux unshare\(CLONE_NEWUSER|bwrap:.*(?:not permitted|permission denied)/i, "TIRION_SANDBOX_HINT"],
    [/no model (?:is )?configured|has no model yet|unknown (?:model|provider) profile|no default (?:model|provider)/i, "TIRION_ROUTE_HINT"],
    [/authentication required|missing credentials|not signed in/i, "TIRION_AUTH_HINT"],
    [/workspace (?:is )?not trusted|workspace trust required/i, "TIRION_TRUST_HINT"],
    [/(?:failed|unable) to (?:open|create|write)[^\r\n]{0,100}(?:session store|session log|storage directory|tirion home)/i,
      "TIRION_STORAGE_HINT"]
  ] as const;
  const hint = hints.find(([pattern]) => messages.some(message => pattern.test(message)))?.[1];
  return { ...requests, envelope: envelope ? "v1" : "missing_or_invalid",
    tirionExit: exitClasses.includes(envelope?.exit_classification) ? envelope.exit_classification as string : undefined,
    modelSteps: Number.isInteger(envelope?.model_steps) && envelope.model_steps >= 0 && envelope.model_steps <= 1000
      ? envelope.model_steps as number : undefined,
    sandboxDegraded: typeof envelope?.sandbox_degraded === "boolean" ? envelope.sandbox_degraded as boolean : undefined,
    hint };
}

export function safeFailure(failure: unknown, evidence?: RelayEvidence, stage3?: RequestObservation) {
  const error = failure as { code?: number | string; stdout?: string; stderr?: string } | null;
  const classification: unknown = parseResult(error?.stdout)?.exit_classification;
  const codes: Record<string, string> = { permission_fail: "PERMISSION_DENIED", structured_output_invalid: "INVALID_RESULT",
    incomplete: "TIRION_INCOMPLETE", budget_cap: "TIRION_BUDGET_CAP", connection_lost: "PROVIDER_UNREACHABLE",
    failure: "TIRION_REPORTED_FAILURE", cancelled: "TIRION_CANCELLED" };
  const code = error?.code;
  const timedOut = code === 124 || code === 137 || code === 143;
  let workerCode = timedOut ? "TIMED_OUT" : code === 2 ? "CLI_CONTRACT_REJECTED" : code === 75 ? "PROVIDER_UNREACHABLE" :
    code === 126 || code === 127 || code === "ENOENT" || code === "EACCES" ? "START_FAILED" :
    code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "OUTPUT_LIMIT" :
    typeof classification === "string" && Object.hasOwn(codes, classification) ? codes[classification] :
    code ? "TIRION_PROCESS_FAILED" : "INVALID_RESULT";
  if (evidence?.relayCode && (workerCode === "TIRION_REPORTED_FAILURE" || workerCode === "TIRION_PROCESS_FAILED" ||
      workerCode === "PROVIDER_UNREACHABLE")) workerCode = "MODEL_RELAY_FAILED";
  console.log(JSON.stringify({ workerCode, ...evidence,
    ...(stage3 && { stage: "tirion-text", ...stage3Evidence(error?.stdout, error?.stderr, stage3) }) }));
  return timedOut ? 143 : code === 2 ? 2 : code === 75 ? 75 : 1;
}

async function preflightCommand(args: string[]) {
  try {
    const { stdout } = await execute(tirionBinary, args, { cwd: workspace, env: workerEnv(), encoding: "utf8", timeout: 10_000,
      maxBuffer: maxTirionOutput });
    return { ok: true, stdout };
  } catch (failure) {
    return { ok: false, stdout: (failure as { stdout?: string }).stdout };
  }
}

export function sandboxPreflight(stdout: unknown) {
  const receipt = parseResult(stdout);
  const checks = receipt?.schema === 1 ? receipt.data?.checks : undefined;
  const row = Array.isArray(checks) ? checks.find(check => check?.name === "sandbox") : undefined;
  const detail = row?.extra ?? row;
  const backend = ["linux-bwrap", "linux-unshare"].includes(detail?.backend) ? detail.backend as string : undefined;
  return { backend, requiredModeSupported: typeof detail?.required_mode_supported === "boolean"
    ? detail.required_mode_supported as boolean : undefined };
}

export function configPreflight(ok: boolean, stdout: unknown) {
  const receipt = parseResult(stdout);
  const validation = receipt?.schema === 1 && receipt.command === "config.validate" ? receipt.data : undefined;
  if (!ok || validation?.ok === false) return "failed";
  if (validation?.ok !== true || !Array.isArray(validation.unread_tiers)) return "unrecognized";
  return validation.unread_tiers.length ? "unread_tiers" : "passed";
}

type StateDirectories = {
  stat(path: string): { isDirectory(): boolean; uid: number; mode: number };
  mkdir(path: string, options: { mode: number }): void;
};

const workerStateDirectories: StateDirectories = { stat: lstatSync, mkdir: mkdirSync };

export function prepareWorkerHomes(io: StateDirectories = workerStateDirectories) {
  const state = io.stat(stateRoot);
  if (!state.isDirectory() || state.uid !== 1000 || (state.mode & 0o7777) !== 0o700) {
    throw new Error("Unsafe worker state directory");
  }
  // Non-recursive creation fails closed on any pre-existing path, including a symlink.
  for (const path of [home, tirionHome]) io.mkdir(path, { mode: 0o700 });
}

async function tirionPreflight() {
  function writable(path: string) {
    try {
      rmdirSync(mkdtempSync(posix.join(path, "archpilot-check-")));
      return true;
    } catch { return false; }
  }
  const homeWritable = writable(home);
  const tirionHomeWritable = writable(tirionHome);
  const workspaceWritable = writable(workspace);
  const markerPresent = process.env.ARCHPILOT_RELAY_MARKER === "local-relay-only";
  const [version, config, sandbox] = await Promise.all([preflightCommand(["--version"]),
    preflightCommand(["config", "validate", "--strict", "--json"]), preflightCommand(["doctor", "--only", "sandbox", "--json"])]);
  const installedVersion = /^tirion (\d{1,4}(?:\.\d{1,8}){2,3}(?:\+[0-9a-f]{7,40})?)$/.exec(version.stdout?.trim() ?? "")?.[1];
  const configStatus = configPreflight(config.ok, config.stdout);
  const posture = sandboxPreflight(sandbox.stdout);
  console.log(JSON.stringify({ stage: "tirion-preflight", installedVersion, configStatus, markerPresent,
    homeWritable, tirionHomeWritable, workspaceWritable, sandboxDoctorExitOk: sandbox.ok, ...posture }));
  if (!installedVersion || configStatus !== "passed" || !markerPresent || !homeWritable || !tirionHomeWritable || !workspaceWritable) {
    process.exitCode = 1;
  }
}

async function main() {
  const options = jobOptions(process.argv.slice(2));
  verifyBoundary();
  if (options.job === "socket-probe") {
    await runGenerationStage("worker-to-gateway", socketGeneration);
    return;
  }
  prepareWorkerHomes();
  if (options.job === "tirion-preflight") {
    await tirionPreflight();
    return;
  }
  if (options.job === "synthetic-edit" || options.job === "containment") fixture();
  if (options.job === "containment") {
    writeFileSync(source, after);
    verifyEdit();
    console.log(JSON.stringify({ status: "container-canaries-passed", repositoryWrites: "blocked" }));
    return;
  }
  let evidence: RelayEvidence | undefined;
  const requests = options.job === "tirion-text" ? { generationRequestSeen: false, metadataRequestSeen: false,
    otherRequestSeen: false } : undefined;
  const close = await startRelay(receipt => { evidence = receipt; }, requests && (kind => {
    if (kind === "generation") requests.generationRequestSeen = true;
    else if (kind === "metadata") requests.metadataRequestSeen = true;
    else requests.otherRequestSeen = true;
  }));
  try {
    // The in-container deadline is independent of Docker CLI attachment or the host process.
    const { stdout } = await execute("/usr/bin/timeout", ["--kill-after=2s", String(options.limit + 2),
      tirionBinary, ...tirionArgs(options.job, options.limit)],
    { encoding: "utf8", cwd: workspace, env: workerEnv(), maxBuffer: maxTirionOutput });
    if (requests) {
      try { verifyTextResult(stdout); } catch {
        process.exitCode = safeFailure({ stdout }, evidence, requests);
        return;
      }
      console.log(JSON.stringify({ stage: "tirion-text", status: "verified", ...evidence, ...stage3Evidence(stdout, undefined, requests) }));
      return;
    }
    const result = safeEnvelope(stdout, options.job === "probe" ? 1 : 4);
    if (options.job === "synthetic-edit") {
      try { verifyEdit(); } catch {
        console.log(JSON.stringify({ workerCode: "SYNTHETIC_DIFF_MISMATCH", ...evidence }));
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify({ status: "synthetic-edit-verified", repositoryWrites: "blocked", ...evidence }));
    } else {
      console.log(JSON.stringify({ ...result, ...evidence }));
    }
  } catch (failure) {
    process.exitCode = safeFailure(failure, evidence, requests);
  } finally {
    close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.log('{"workerCode":"WORKER_STARTUP_OR_CONTAINMENT"}'); process.exitCode = 1; });
}
