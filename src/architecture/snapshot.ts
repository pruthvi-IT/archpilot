import { createHash } from "node:crypto";

export const limits = { entries: 12_000, files: 800, blob: 128 * 1024, total: 8 * 1024 * 1024,
  tree: 4 * 1024 * 1024, edges: 12_000, localObjects: 30_000, milliseconds: 45_000 } as const;
export const shaPattern = /^[a-f0-9]{40}$/;
export const aliasPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const slugPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const branchSegment = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}$/;

export function validRevision(value: string) {
  return shaPattern.test(value) || (value.length <= 128 && !value.includes("..") &&
    value.split("/").every(part => branchSegment.test(part) && !part.endsWith(".") && !part.endsWith(".lock")));
}

export const scanErrors = {
  INVALID_REVISION: [400, "Select an explicit branch name or full lowercase commit SHA."],
  REVISION_NOT_FOUND: [404, "The approved repository or revision was not found."],
  SCAN_LIMIT: [413, "The repository exceeded an ingestion limit."],
  UNSUPPORTED_REPOSITORY: [422, "The repository layout or Git data is unsupported."],
  NOT_DART_PROJECT: [422, "No supported Dart or Flutter package was found."],
  SOURCE_UNAVAILABLE: [502, "The approved repository could not be read."],
  SCAN_TIMEOUT: [504, "The repository scan timed out."]
} as const;

export class ScanError extends Error {
  constructor(readonly code: keyof typeof scanErrors) { super(scanErrors[code][1]); }
}

export type ApprovedSource = { kind: "github"; slug: string } | { kind: "local"; path: string };
export type Entry = { path: string; oid: string; regular: boolean; size?: number };
export type Snapshot = { commit: string; entries: Entry[]; read(entry: Entry): Promise<Buffer> };
export type OpenSnapshot = <T>(revision: string, signal: AbortSignal, use: (snapshot: Snapshot) => Promise<T>) => Promise<T>;

// Narrow path syntax prevents Windows aliases, separator ambiguity, controls and traversal.
export function safePath(path: string) {
  return path.length <= 240 && path.split("/").every(part => /^[a-z0-9_][a-z0-9_.-]{0,79}$/i.test(part) &&
    !part.endsWith(".") && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part));
}

const ignoredDirectory = /^(?:build|node_modules|vendor|third_party|coverage|generated|gen|Pods|\.dart_tool)$/i;
const credentialName = /(?:^|[_.-])(?:secrets?|credentials?|tokens?|private[_-]?keys?|api[_-]?keys?|firebase_options|google_services)(?:[_.-]|$)/i;
const generatedName = /(?:\.g|\.freezed|\.gr|\.mocks|\.gen|\.chopper|\.config)\.dart$|^generated(?:_|\.)/i;
export function candidatePath(path: string) {
  if (!safePath(path)) return false;
  const parts = path.split("/");
  const name = parts.pop()!;
  return !parts.some(part => ignoredDirectory.test(part) || credentialName.test(part)) &&
    !credentialName.test(name) && !generatedName.test(name) && (name === "pubspec.yaml" || name.endsWith(".dart"));
}

// Heuristics are a second filter, not a guarantee. Never return blob text or YAML values.
export function looksSensitive(text: string) {
  return /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{30,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{20,}|AQ\.[A-Za-z0-9_.-]{24,})\b/i.test(text) ||
    /\b(?:password|secret|token|api[_-]?key)\s*[:=]\s*['"][^'"\r\n]{8,}/i.test(text);
}

export function assertBlob(blob: Buffer, entry: Entry) {
  const hash = createHash("sha1").update(`blob ${blob.length}\0`).update(blob).digest("hex");
  if (entry.oid !== hash || (entry.size !== undefined && blob.length !== entry.size)) throw new ScanError("SOURCE_UNAVAILABLE");
}

export function validateTree(entries: Entry[]) {
  if (entries.length > limits.entries) throw new ScanError("SCAN_LIMIT");
  if (new Set(entries.map(entry => entry.path)).size !== entries.length) throw new ScanError("SOURCE_UNAVAILABLE");
  return entries;
}
