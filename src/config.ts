import { isAbsolute, resolve } from "node:path";
import { parsePolicy, type Policy } from "./architecture/policy.js";
import { aliasPattern, slugPattern, type ApprovedSource } from "./architecture/snapshot.js";
import { validSonarBinding, type SonarBinding } from "./sonar.js";

export const defaultGeminiModel = "google:gemini-3.5-flash";

export class ConfigError extends Error {}

export function readGeminiConfig(env: NodeJS.ProcessEnv) {
  const model = env.OMEGA_MODEL || defaultGeminiModel;
  if (model.length > 100 || !/^google:gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(model)) {
    throw new ConfigError("Set OMEGA_MODEL to a google:gemini-… model ID or leave it unset to use the default.");
  }
  const apiKey = env.GEMINI_API_KEY || undefined;
  if (apiKey !== undefined && !/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new ConfigError("GEMINI_API_KEY cannot be used as an HTTP header value.");
  }
  return { model, apiKey };
}

function integer(value: string | undefined, key: string, fallback: number, min: number, max: number) {
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new ConfigError(`${key} must be an integer between ${min} and ${max}.`);
  }
  return number;
}

function executablePath(path: string | undefined, key: string) {
  if (path && (!isAbsolute(path) || /[\x00-\x1f]/.test(path) ||
      (process.platform === "win32" && !/\.exe$/i.test(path)))) {
    throw new ConfigError(`${key} must be an absolute path to a native executable.`);
  }
  return path || undefined;
}

function approvedRepositories(text: string | undefined, gitExecutable?: string) {
  const sources = new Map<string, ApprovedSource>();
  if (!text) return sources;
  const invalid = () => new ConfigError("ARCHPILOT_APPROVED_REPOSITORIES must be a JSON object of approved GitHub slugs or absolute local Git paths.");
  if (text.length > 16_384) throw invalid();
  let entries: Record<string, unknown>;
  try { entries = JSON.parse(text); } catch { throw invalid(); }
  if (!entries || typeof entries !== "object" || Array.isArray(entries) || Object.keys(entries).length > 32) throw invalid();
  for (const [alias, raw] of Object.entries(entries)) {
    if (!aliasPattern.test(alias) || !raw || typeof raw !== "object" || Object.keys(raw).length !== 2) throw invalid();
    const source = raw as Partial<ApprovedSource>;
    if (source.kind === "github" && typeof source.slug === "string" && slugPattern.test(source.slug) &&
        !source.slug.endsWith(".") && !source.slug.includes("..")) sources.set(alias, { kind: "github", slug: source.slug });
    else if (source.kind === "local" && typeof source.path === "string" && source.path.length <= 1024 &&
        isAbsolute(source.path) && !/^[\\/]{2}/.test(source.path) && !/[\x00-\x1f]/.test(source.path) &&
        (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(source.path))) {
      if (!gitExecutable) throw new ConfigError("Set ARCHPILOT_REPOSITORY_GIT_EXECUTABLE for approved local repositories.");
      sources.set(alias, { kind: "local", path: source.path });
    } else throw invalid();
  }
  return sources;
}

function architecturePolicies(text: string | undefined, sources: Map<string, ApprovedSource>) {
  const policies = new Map<string, Policy>();
  if (!text) return policies;
  try {
    if (text.length > 32_768) throw new Error();
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    for (const [alias, policy] of Object.entries(value)) {
      if (!sources.has(alias)) throw new Error();
      policies.set(alias, parsePolicy(policy));
    }
    return policies;
  } catch {
    throw new ConfigError("ARCHPILOT_ARCHITECTURE_POLICIES must contain valid policies keyed by approved repository alias.");
  }
}

function workflowConfig(env: NodeJS.ProcessEnv, sources: Map<string, ApprovedSource>) {
  const aliases = (env.ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES ?? "").split(",").filter(Boolean);
  if (aliases.some(alias => !sources.has(alias)) || new Set(aliases).size !== aliases.length) {
    throw new ConfigError("ARCHPILOT_WORKFLOW_MODEL_REPOSITORIES must be distinct approved aliases separated by commas.");
  }
  const root = env.ARCHPILOT_WORKFLOW_RUNS_DIR || resolve("runs", "private");
  if (!isAbsolute(root) || /[\x00-\x1f]/.test(root)) throw new ConfigError("ARCHPILOT_WORKFLOW_RUNS_DIR must be an absolute private directory.");
  return { aliases: new Set(aliases), root, requestBudget: integer(env.ARCHPILOT_WORKFLOW_MODEL_REQUESTS,
    "ARCHPILOT_WORKFLOW_MODEL_REQUESTS", 8, 4, 24), timeoutMs: integer(env.ARCHPILOT_WORKFLOW_TIMEOUT_SECONDS,
    "ARCHPILOT_WORKFLOW_TIMEOUT_SECONDS", 180, 30, 600) * 1000 };
}

function sonarConfig(env: NodeJS.ProcessEnv, sources: Map<string, ApprovedSource>) {
  const targets = new Map<string, SonarBinding>();
  const text = env.ARCHPILOT_SONAR_TARGETS;
  if (text) {
    try {
      if (text.length > 8192) throw new Error();
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      for (const [alias, entry] of Object.entries(parsed)) {
        if (!sources.has(alias) || !entry || typeof entry !== "object" || Object.keys(entry).length !== 2 ||
            typeof entry.project !== "string" || typeof entry.branch !== "string") throw new Error();
        const binding = { project: entry.project, branch: entry.branch, scope: "target" } as const;
        if (!validSonarBinding(binding)) throw new Error();
        targets.set(alias, binding);
      }
    } catch { throw new ConfigError("ARCHPILOT_SONAR_TARGETS must map approved aliases to a target project and branch."); }
  }
  return { targets, token: env.SONAR_TOKEN || undefined };
}

export function loadConfig(env = process.env) {
  const logLevel = env.ARCHPILOT_LOG_LEVEL || "info";
  if (logLevel !== "error" && logLevel !== "warn" && logLevel !== "info" && logLevel !== "silent") {
    throw new ConfigError("ARCHPILOT_LOG_LEVEL must be error, warn, info or silent.");
  }
  const executable = executablePath(env.ARCHPILOT_TIRION_EXECUTABLE, "ARCHPILOT_TIRION_EXECUTABLE");
  const dockerExecutable = executablePath(env.ARCHPILOT_TIRION_DOCKER_EXECUTABLE, "ARCHPILOT_TIRION_DOCKER_EXECUTABLE");
  const workerHome = env.ARCHPILOT_TIRION_WORKER_HOME || undefined;
  if (workerHome && (!isAbsolute(workerHome) || /[\x00-\x1f]/.test(workerHome))) {
    throw new ConfigError("ARCHPILOT_TIRION_WORKER_HOME must be an absolute path to a dedicated Tirion profile.");
  }
  const gitExecutable = executablePath(env.ARCHPILOT_REPOSITORY_GIT_EXECUTABLE, "ARCHPILOT_REPOSITORY_GIT_EXECUTABLE");
  const sources = approvedRepositories(env.ARCHPILOT_APPROVED_REPOSITORIES, gitExecutable);
  return {
    architecture: { gitExecutable, sources, policies: architecturePolicies(env.ARCHPILOT_ARCHITECTURE_POLICIES, sources) },
    workflow: workflowConfig(env, sources),
    host: "127.0.0.1",
    port: integer(env.ARCHPILOT_PORT, "ARCHPILOT_PORT", 3000, 1, 65535),
    logLevel,
    gemini: readGeminiConfig(env),
    sonar: sonarConfig(env, sources),
    tirion: { executable, ...(dockerExecutable ? { dockerExecutable } : {}), workerHome,
      timeoutSeconds: integer(env.ARCHPILOT_TIRION_TIMEOUT_SECONDS,
      "ARCHPILOT_TIRION_TIMEOUT_SECONDS", 30, 5, 120) }
  } as const;
}

export type AppConfig = ReturnType<typeof loadConfig>;
export type TirionConfig = AppConfig["tirion"];
