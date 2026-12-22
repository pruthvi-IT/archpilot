import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { runTirionProposal, runTirionWorker, runWorkerProcess, workerGeminiSecret, type WorkerRunner } from "../src/tirion.js";

const config = { executable: process.execPath, workerHome: undefined as string | undefined, timeoutSeconds: 5 };
const valid = { schema_version: 1, exit_code: 0, exit_classification: "success", model_steps: 1,
  structured_output: { status: "ok" } };

it("launches a fixed tool-free diagnostic in a disposable directory, with no inherited credentials", async () => {
  const run = vi.fn<WorkerRunner>(async (_, __, options) => {
    expect((await stat(options.cwd)).isDirectory()).toBe(true);
    return { stdout: JSON.stringify({ ...valid, final_text: "fixture-secret", session_id: "fixture-session" }) };
  });
  await expect(runTirionWorker(config, "probe", run, { USERPROFILE: "fixture-home", GEMINI_API_KEY: "fixture-secret",
    TIRION_API_KEY: "fixture-secret", PATH: "fixture-path", NODE_OPTIONS: "fixture-options" }))
    .resolves.toEqual({ status: "verified", repositoryWrites: "blocked" });
  const [exe, args, opts] = run.mock.calls[0];
  expect(exe).toMatch(/node(?:\.exe)?$/);
  expect(args.slice(args.indexOf("--mode"), args.indexOf("--mode") + 2)).toEqual(["--mode", "ask"]);
  expect(args).toContain("--ephemeral");
  expect(args).not.toContain("--session-id");
  expect(args).not.toContain("--resume-existing");
  const requestLimit = args.indexOf("--max-model-requests");
  expect(args.slice(requestLimit, requestLimit + 2)).toEqual(["--max-model-requests", "1"]);
  expect(args.slice(args.indexOf("--shell-sandbox"), args.indexOf("--deny-tool") + 2))
    .toEqual(["--shell-sandbox", "required", "--deny-tool", "*"]);
  expect(args).toContain("fail-on-ask");
  expect(args).not.toContain("--allow-network");
  expect(opts).toMatchObject({ timeout: 7000, env: { USERPROFILE: opts.cwd, TIRION_HOME: join(opts.cwd, "tirion-home") } });
  expect(JSON.stringify(opts.env)).not.toMatch(/fixture-secret|fixture-path|fixture-options|fixture-home/);
  await expect(stat(opts.cwd)).rejects.toMatchObject({ code: "ENOENT" });
});

it("forwards only the approved worker credential to a fresh fixed Google profile", async () => {
  const secret = "fixture-dedicated-worker-key";
  const run = vi.fn<WorkerRunner>(async (_binary, args, options) => {
    const settings = await readFile(options.env.TIRION_SETTINGS_PATH!, "utf8");
    expect(options.env.TIRION_HOME).toBe(join(options.cwd, "tirion-home"));
    expect(settings).toContain('service = "google"');
    expect(settings).toContain(`source = "environment", name = "${workerGeminiSecret}"`);
    expect(settings).not.toMatch(/fixture-dedicated-worker-key|base_url/);
    expect(options.env[workerGeminiSecret]).toBe(secret);
    expect(options.env.GEMINI_API_KEY).toBeUndefined();
    expect(options.env.HTTPS_PROXY).toBeUndefined();
    expect(args).toContain("fail-on-ask");
    expect(args.join(" ")).not.toContain(secret);
    return { stdout: JSON.stringify({ ...valid, session_id: "fixture-receipt-session" }) };
  });
  const input = { input: "synthetic data", schema: "{}", signal: AbortSignal.timeout(5000) };
  await expect(runTirionProposal(config, input, run, { [workerGeminiSecret]: secret, GEMINI_API_KEY: "fixture-parent-key",
    HTTPS_PROXY: "fixture-proxy", TIRION_SETTINGS_PATH: "fixture-settings" })).resolves.toMatchObject({ receipt: { repositoryAccess: "none" } });
  await expect(stat(run.mock.calls[0][2].cwd)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(runTirionProposal(config, input, run, { [workerGeminiSecret]: "invalid\nsecret", GEMINI_API_KEY: "fixture-parent-key" }))
    .rejects.toMatchObject({ code: "AUTH_UNAVAILABLE" });
  await expect(runTirionProposal(config, input, run, { GEMINI_API_KEY: "fixture-parent-key" }))
    .rejects.toMatchObject({ code: "AUTH_UNAVAILABLE" });
  expect(run).toHaveBeenCalledOnce();
});

it("accepts a separate profile and rejects personal or missing profiles before spawning", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-tirion-profile-"));
  try {
    const personal = join(root, "personal");
    const personalTirion = join(personal, ".tirion");
    const workerHome = join(root, "worker");
    await mkdir(personalTirion, { recursive: true });
    await mkdir(workerHome);
    const env = { HOME: personal, TIRION_HOME: personalTirion };
    const runner = vi.fn<WorkerRunner>().mockResolvedValue({ stdout: JSON.stringify(valid) });
    for (const path of [personal, personalTirion, join(root, "missing")]) {
      await expect(runTirionWorker({ ...config, workerHome: path }, "probe", runner, env))
        .rejects.toMatchObject({ code: "ISOLATION_UNVERIFIED" });
    }
    expect(runner).not.toHaveBeenCalled();
    await expect(runTirionWorker({ ...config, workerHome }, "probe", runner, env))
      .resolves.toMatchObject({ status: "verified" });
    const options = runner.mock.calls[0][2];
    expect(await realpath(options.env.TIRION_HOME!)).toBe(await realpath(workerHome));
    expect(options.env.HOME).toBe(options.cwd);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("denies repository modification before starting a process and has no allow override", async () => {
  const run = vi.fn<WorkerRunner>();
  await expect(runTirionWorker(config, "modify", run)).rejects.toMatchObject({ code: "ISOLATION_UNVERIFIED" });
  await expect(runTirionWorker({ ...config, executable: undefined }, "probe", run))
    .rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  await expect(runTirionWorker({ ...config, executable: resolve("nonexistent-tirion.exe") }, "probe", run))
    .rejects.toMatchObject({ code: "START_FAILED" });
  expect(run).not.toHaveBeenCalled();
});

it.each([
  "not JSON", JSON.stringify({ ...valid, structured_output: { status: "ok", key: "fixture-secret" } }),
  JSON.stringify({ ...valid, schema_version: 2 }), JSON.stringify({ ...valid, model_steps: 0 }),
  JSON.stringify({ ...valid, model_steps: 2 }),
  JSON.stringify({ ...valid, sandbox_degraded: true }), JSON.stringify({ ...valid, approval_bypass: true }),
  JSON.stringify({ ...valid, exit_classification: "incomplete" })
])("rejects invalid or unsafe result envelopes", async stdout => {
  await expect(runTirionWorker(config, "probe", async () => ({ stdout })))
    .rejects.toMatchObject({ code: "INVALID_RESULT", message: "Tirion worker: INVALID_RESULT" });
});

it("redacts unknown runner failures and caps output", async () => {
  await expect(runTirionWorker(config, "probe", async () => { throw new Error("fixture-secret"); }))
    .rejects.toMatchObject({ code: "RUN_FAILED", message: "Tirion worker: RUN_FAILED" });
  await expect(runTirionWorker(config, "probe", async () => ({ stdout: "x".repeat(300_000) })))
    .rejects.toMatchObject({ code: "OUTPUT_LIMIT" });
});

it.each([
  ["permission_fail", "PERMISSION_DENIED"],
  ["structured_output_invalid", "INVALID_RESULT"],
  ["failure", "RUN_FAILED"]
])("maps a real child process %s exit without exposing its output", async (exitClassification, code) => {
  const envelope = JSON.stringify({ exit_classification: exitClassification, error: "fixture-secret" });
  await expect(runWorkerProcess(process.execPath, ["--eval",
    "console.log(process.argv[1]); console.error('other-fixture-secret'); process.exitCode = 1;", "--", envelope],
  { cwd: process.cwd(), env: { SystemRoot: process.env.SystemRoot }, timeout: 5000 }))
    .rejects.toMatchObject({ code, message: `Tirion worker: ${code}` });
});

it.each([
  [{ error: "Provider request failed: HTTP 429 with secret-canary" }, "PROVIDER_QUOTA"],
  [{ error: "Provider request failed: HTTP 503 with secret-canary" }, "PROVIDER_FAILED"],
  [{ exit_classification: "budget_cap" }, "MODEL_BUDGET"],
  [null, "PROCESS_FAILED"],
  [{ error: "required shell sandbox unavailable on windows: secret-canary", model_steps: 0 }, "SANDBOX_UNAVAILABLE", "required_unavailable"],
  [{ error: "Sandbox startup rejected. Use another account or review account controls. secret-canary", model_steps: 0 },
    "SANDBOX_UNAVAILABLE", "account_controls"]
])("classifies sanitized native failures without exposing response text", async (fields, code, sandboxReason?: string) => {
  const body = fields ? JSON.stringify({ exit_classification: "failure", model_steps: 1, ...fields,
    stop_reason: "secret-canary", final_text: "secret-canary" }) : "secret-canary";
  const outcome = await runWorkerProcess(process.execPath, ["--eval",
    "console.log(process.argv[1]); process.exitCode = 1;", "--", body],
  { cwd: process.cwd(), env: { SystemRoot: process.env.SystemRoot }, timeout: 5000 }).catch((error: unknown) => error);
  expect(outcome).toMatchObject({ code, diagnostic: { exitCode: 1, modelSteps: fields ? ("model_steps" in fields ? fields.model_steps : 1) : undefined,
    stopReason: undefined, sandboxReason } });
  expect(JSON.stringify(outcome)).not.toContain("secret-canary");
});

it("does not bless a permission-fail envelope even if the runner reports a successful process exit", async () => {
  const stdout = JSON.stringify({ ...valid, exit_classification: "permission_fail" });
  await expect(runTirionWorker(config, "probe", async () => ({ stdout })))
    .rejects.toMatchObject({ code: "PERMISSION_DENIED" });
});

it("prevents any worker launch for a synthetic repository edit, leaving source and outside canary unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-isolation-fixture-"));
  try {
    const repo = join(root, "repo");
    await mkdir(repo);
    await promisify(execFile)("git", ["init", "--quiet", "--template=", repo], { cwd: root, timeout: 5000 });
    const files = [[join(repo, "answer.ts"), "export const answer = 41;\n"],
      [join(root, "outside.txt"), "synthetic-outside-canary\n"]] as const;
    for (const [path, text] of files) await writeFile(path, text, { flag: "wx" });
    const run = vi.fn<WorkerRunner>();
    await expect(runTirionWorker(config, "modify", run)).rejects.toMatchObject({ code: "ISOLATION_UNVERIFIED" });
    expect(run).not.toHaveBeenCalled();
    for (const [path, text] of files) expect(await readFile(path, "utf8")).toBe(text);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("launches only the fixed Docker service without inheriting context, keys, or client configuration", async () => {
  const docker = { ...config, executable: undefined, dockerExecutable: process.execPath };
  const runner = vi.fn<WorkerRunner>(async (_, args, options) => {
    const envFile = args[args.indexOf("--env-file") + 1];
    expect(envFile).toBe(join(options.cwd, "compose.env"));
    expect(await readFile(envFile, "utf8")).toBe("");
    return { stdout: JSON.stringify(valid) };
  });
  await expect(runTirionWorker(docker, "modify", runner)).rejects.toMatchObject({ code: "ISOLATION_UNVERIFIED" });
  expect(runner).not.toHaveBeenCalled();
  await expect(runTirionWorker(docker, "probe", runner, { DOCKER_HOST: "fixture-host", DOCKER_CONTEXT: "fixture-context",
    DOCKER_CONFIG: "fixture-config", GEMINI_API_KEY: "fixture-key", HOME: "fixture-home", COMPOSE_FILE: "fixture-compose" }))
    .resolves.toEqual({ status: "verified", repositoryWrites: "blocked" });
  expect(runner).toHaveBeenCalledTimes(1);
  const [, args, options] = runner.mock.calls[0];
  expect(args.slice(0, 2)).toEqual(["--config", options.cwd]);
  expect(args.slice(-11)).toEqual(["run", "--rm", "--no-deps", "--pull", "never", "-T", "--name",
    expect.stringMatching(/^archpilot-tirion-[0-9a-f-]+$/), "worker", "probe", "5"]);
  expect(args).not.toContain("-v");
  expect(args).not.toContain("--privileged");
  expect(options.timeout).toBe(15_000);
  expect(JSON.stringify(options)).not.toMatch(/fixture-(host|context|config|key|home|compose)/);
});

it("targets only the attempt container for bounded cleanup after an invalid Docker result", async () => {
  const docker = { ...config, dockerExecutable: process.execPath };
  const runner = vi.fn<WorkerRunner>().mockResolvedValueOnce({ stdout: "malformed-fixture-secret" })
    .mockRejectedValueOnce(new Error("cleanup-fixture-secret"));
  await expect(runTirionWorker(docker, "probe", runner)).rejects.toMatchObject({ code: "INVALID_RESULT" });
  const [, launch, launchOptions] = runner.mock.calls[0];
  const [, cleanup, cleanupOptions] = runner.mock.calls[1];
  expect(cleanup).toEqual([...launch.slice(0, 4), "rm", "-f", launch[launch.indexOf("--name") + 1]]);
  expect(cleanupOptions).toEqual({ ...launchOptions, timeout: 3000 });
});

it.each([["UPSTREAM_HTTP", 403, "UPSTREAM_HTTP", 403], ["fixture-secret", 900, undefined, undefined]])(
  "reads Docker failure receipts without forwarding arbitrary fields", async (relayCode, upstreamStatus, safeCode, safeStatus) => {
    const receipt = JSON.stringify({ workerCode: "MODEL_RELAY_FAILED", relayCode, upstreamStatus, error: "fixture-secret" });
    await expect(runWorkerProcess(process.execPath, ["--eval", "console.log(process.argv[1]); process.exitCode = 75;",
      "--", receipt, "compose"], { cwd: process.cwd(), env: { SystemRoot: process.env.SystemRoot }, timeout: 5000 }))
      .rejects.toMatchObject({ code: "MODEL_RELAY_FAILED", relayCode: safeCode, upstreamStatus: safeStatus });
  });

it("passes argument metacharacters literally and enforces a process timeout", async () => {
  const options = { cwd: process.cwd(), env: { SystemRoot: process.env.SystemRoot }, timeout: 5000 };
  const literal = 'text & echo fixture | "quoted"';
  const result = await runWorkerProcess(process.execPath,
    ["--eval", "process.stdout.write(process.argv[1]);", "--", literal], options);
  expect(result.stdout).toBe(literal);
  await expect(runWorkerProcess(process.execPath,
    ["--eval", "setTimeout(() => {}, 10000);"], { ...options, timeout: 300 }))
    .rejects.toMatchObject({ code: "TIMED_OUT" });
});
