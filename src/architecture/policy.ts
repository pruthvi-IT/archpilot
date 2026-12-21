import { createHash } from "node:crypto";
import { layers, packageName, type Layer } from "./dart.js";
import { compareStableKeys } from "./order.js";
import { defaultThresholds, ruleIds, rules, severities, type RuleId, type Severity, type Thresholds } from "./rules.js";
import { looksSensitive, safePath } from "./snapshot.js";

const roles = ["repositoryImplementation", "networking", "persistence", "composition"] as const;
export type Role = typeof roles[number];
type Boundary = { from: string; to: string; reason: string };
type Classification = { path: string; layer?: Layer; feature?: string; role?: Role };
type Exception = { rule: RuleId; from: string; to?: string; reason: string };
type Setting = { severity: Severity; confidence: number; enabled: boolean };
export type Policy = {
  id: string;
  allowedLayers: Record<Layer, Layer[]>;
  featureAllowances: Boundary[];
  domainBoundaries: Boundary[];
  classification: Classification[];
  exclusions: { path: string; reason: string }[];
  exceptions: Exception[];
  infrastructurePackages: string[];
  thresholds: Thresholds;
  settings: Record<RuleId, Setting>;
};

const defaultLayers: Record<Layer, readonly Layer[]> = {
  presentation: ["presentation", "domain", "core", "shared"],
  domain: ["domain", "core"],
  data: ["data", "domain", "core", "shared"],
  core: ["core"], shared: ["shared", "core"], unclassified: layers
};
const defaultPackages = ["cloud_firestore", "dio", "drift", "flutter_secure_storage", "hive", "http", "isar", "shared_preferences", "sqflite"];
const schemaError = () => new Error("Invalid architecture policy.");
function record(raw: unknown, keys: readonly string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !keys.includes(key))) throw schemaError();
  return raw as Record<string, unknown>;
}
function select<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== "string" || !values.includes(value as T)) throw schemaError();
  return value as T;
}
function list<T>(value: unknown, parse: (item: unknown) => T, limit = 80): T[] {
  if (!Array.isArray(value) || value.length > limit) throw schemaError();
  return value.map(parse);
}
function path(value: unknown) {
  if (typeof value !== "string" || !safePath(value) || looksSensitive(value)) throw schemaError();
  return value;
}
function reason(value: unknown) {
  if (typeof value !== "string" || value.trim().length < 4 || value.length > 240 || /[\x00-\x1f]/.test(value) || looksSensitive(value)) throw schemaError();
  return value;
}
function boundary(value: unknown): Boundary {
  const item = record(value, ["from", "to", "reason"]);
  return { from: path(item.from), to: path(item.to), reason: reason(item.reason) };
}
function classificationItem(value: unknown): Classification {
  const item = record(value, ["path", "layer", "feature", "role"]);
  const result: Classification = { path: path(item.path) };
  if (item.layer !== undefined) result.layer = select(item.layer, layers);
  if (item.feature !== undefined) {
    if (typeof item.feature !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(item.feature) || looksSensitive(item.feature)) throw schemaError();
    result.feature = item.feature;
  }
  if (Object.keys(result).length === 1 && item.role === undefined) throw schemaError();
  if (item.role !== undefined) result.role = select(item.role, roles);
  return result;
}
function exceptionItem(value: unknown): Exception {
  const item = record(value, ["rule", "from", "to", "reason"]);
  const rule = select(item.rule, ruleIds);
  const target = item.to;
  if (target !== undefined && !["AP001", "AP002", "AP003", "AP004", "AP005", "AP006", "AP007", "AP011"].includes(rule)) throw schemaError();
  const external = typeof target === "string" && /^(?:dart:|package:)[a-z][a-z0-9_]{0,63}$/.test(target) && !looksSensitive(target);
  return { rule, from: path(item.from), ...(target !== undefined && { to: external ? target : path(target) }), reason: reason(item.reason) };
}
function setting(raw: unknown, id: RuleId): Setting {
  const item = record(raw, ["severity", "confidence", "enabled"]);
  const defaults = rules[id];
  const confidence = item.confidence === undefined ? defaults.confidence : item.confidence;
  const max = defaults.category === "advisory" ? 0.79 : 1;
  if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > max ||
      (item.enabled !== undefined && typeof item.enabled !== "boolean")) throw schemaError();
  return { severity: item.severity === undefined ? defaults.severity : select(item.severity, severities),
    confidence, enabled: item.enabled !== false };
}

export function parsePolicy(raw: unknown): Policy {
  const item = record(raw, ["allowedLayers", "featureAllowances", "domainBoundaries", "classification", "exclusions", "exceptions",
    "infrastructurePackages", "thresholds", "rules"]);
  const settingOr = (source: Record<string, unknown>, key: string, fallback: unknown) => Object.hasOwn(source, key) ? source[key] : fallback;
  const layerOverrides = record(settingOr(item, "allowedLayers", {}), layers);
  const allowedLayers = {} as Policy["allowedLayers"];
  // Keep the canonical v1 policy order; its digest participates in workflow identity.
  for (const layer of layers) allowedLayers[layer] = [...new Set(list(settingOr(layerOverrides, layer, defaultLayers[layer]), value => select(value, layers)))].sort(compareStableKeys);
  const thresholds = { ...defaultThresholds };
  const thresholdKeys = Object.keys(thresholds) as (keyof Thresholds)[];
  const overrides = record(settingOr(item, "thresholds", {}), thresholdKeys);
  for (const key of thresholdKeys) {
    const value = Object.hasOwn(overrides, key) ? overrides[key] : thresholds[key];
    const minimum = key === "duplicateTokens" ? 12 : 1;
    if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > 10_000) throw schemaError();
    thresholds[key] = value;
  }
  const settings = {} as Policy["settings"];
  const ruleOverrides = record(settingOr(item, "rules", {}), ruleIds);
  for (const id of ruleIds) settings[id] = setting(Object.hasOwn(ruleOverrides, id) ? ruleOverrides[id] : {}, id);
  const classification = list(settingOr(item, "classification", []), classificationItem).sort((a, b) => a.path.length - b.path.length);
  if (new Set(classification.map(entry => entry.path)).size !== classification.length) throw schemaError();
  const content = { allowedLayers, thresholds, settings, classification,
    featureAllowances: list(settingOr(item, "featureAllowances", []), boundary), domainBoundaries: list(settingOr(item, "domainBoundaries", []), boundary),
    exceptions: list(settingOr(item, "exceptions", []), exceptionItem),
    exclusions: list(settingOr(item, "exclusions", []), value => {
      const entry = record(value, ["path", "reason"]);
      return { path: path(entry.path), reason: reason(entry.reason) };
    }),
    infrastructurePackages: [...new Set(list(settingOr(item, "infrastructurePackages", defaultPackages), value => {
      if (typeof value !== "string" || !packageName.test(value) || looksSensitive(value)) throw schemaError();
      return value;
    }))].sort(compareStableKeys) };
  return { ...content, id: createHash("sha256").update("archpilot-policy-v1\0" + JSON.stringify(content)).digest("hex") };
}

export const defaultPolicy = parsePolicy({});
export function matchesPath(path: string, prefix: string) { return path === prefix || path.startsWith(`${prefix}/`); }