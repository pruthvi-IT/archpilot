import { posix } from "node:path";
import { classify, dartDirectives, layers, packageName, pubspec, type DartProject, type DirectiveLocation } from "./dart.js";
import { compareLabels } from "./order.js";
import { candidatePath, limits, looksSensitive, safePath, ScanError, type Entry, type Snapshot } from "./snapshot.js";

export const warningCodes = ["UNSAFE_OR_EXCLUDED", "NON_REGULAR_SOURCE", "OVERSIZED_FILE", "REDACTED_SOURCE", "NON_TEXT_SOURCE",
  "INVALID_PUBSPEC", "PARTIAL_DIRECTIVES", "UNRESOLVED_DIRECTIVE", "DUPLICATE_PACKAGE_NAME"] as const;
type Warning = typeof warningCodes[number];
export type SourceRange = { startLine: number; endLine: number };
export type Relationship = { from: string; to: string; kind: "import" | "export" | "part" | "part_of";
  scope: "file" | "external" | "sdk"; conditional: boolean; range: SourceRange };
export type SourceFile = ReturnType<typeof classify> & { path: string; project: string };
export type Observation = { source(file: SourceFile, text: string, line: (offset: number) => number): void;
  relationship(edge: Relationship): void };

function lineLookup(text: string) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length);
  return (offset: number) => {
    let low = 0, high = starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid;
    }
    return low + 1;
  };
}
const sourceFolders = new Set(["lib", "bin", "test", "integration_test", "tool"]);
const maxLabels = 2000;

function hasGeneratedHeader(text: string) {
  // Check actual line comments in the original bounded prefix. Indentation cannot
  // cross a line boundary, and each matched comment is inspected once.
  for (const [comment] of text.slice(0, 512).matchAll(/^[^\S\r\n\u2028\u2029]*\/\/[^\r\n]*/gm)) {
    if (/GENERATED CODE|DO NOT MODIFY/i.test(comment)) return true;
  }
  return false;
}

async function textOf(snapshot: Snapshot, entry: Entry, warn: (code: Warning) => void,
  debit: (bytes: number) => void) {
  if (entry.size === undefined || entry.size > limits.blob) { warn("OVERSIZED_FILE"); return; }
  debit(entry.size);
  const bytes = await snapshot.read(entry);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { warn("NON_TEXT_SOURCE"); return; }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) { warn("NON_TEXT_SOURCE"); return; }
  const sensitive = looksSensitive(text);
  if (sensitive || (entry.path.endsWith(".dart") && hasGeneratedHeader(text))) {
    warn(sensitive ? "REDACTED_SOURCE" : "UNSAFE_OR_EXCLUDED");
    return;
  }
  return text;
}

function under(root: string, path: string) { return root === "." || path.startsWith(`${root}/`); }
function relative(root: string, path: string) { return root === "." ? path : path.slice(root.length + 1); }
function joinUri(root: string, suffix: string) {
  if (!/^[A-Za-z0-9_./-]{1,240}$/.test(suffix) || suffix.startsWith("/")) return;
  const path = posix.join(root, suffix);
  return safePath(path) ? path : undefined;
}

function target(path: string, uri: string, byName: Map<string, DartProject | null>) {
  if (/^dart:[a-z][a-z0-9_]{0,63}$/.test(uri)) return { sdk: true };
  if (uri.startsWith("package:")) {
    const match = /^package:([^/]+)\/(.+)$/.exec(uri);
    if (!match || !packageName.test(match[1]) || !safePath(match[2]) || looksSensitive(match[1])) return {};
    const project = byName.get(match[1]);
    if (project) return { path: joinUri(posix.join(project.root, "lib"), match[2]) };
    if (project === null) return {};
    return { external: match[1] };
  }
  return { path: joinUri(posix.dirname(path), uri) };
}

export async function mapSnapshot(snapshot: Snapshot, signal: AbortSignal, observe?: Observation) {
  const warnings = new Map<Warning, number>();
  const warn = (code: Warning) => warnings.set(code, (warnings.get(code) ?? 0) + 1);
  let bytes = 0;
  const debit = (size: number) => { bytes += size; if (bytes > limits.total) throw new ScanError("SCAN_LIMIT"); };
  const entries = snapshot.entries.filter(entry => {
    if (!/\.dart$|(?:^|\/)pubspec\.yaml$/.test(entry.path)) return false;
    if (!candidatePath(entry.path) || looksSensitive(entry.path)) { warn("UNSAFE_OR_EXCLUDED"); return false; }
    if (!entry.regular) { warn("NON_REGULAR_SOURCE"); return false; }
    return true;
  }).sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
  if (entries.length > limits.files) throw new ScanError("SCAN_LIMIT");
  const sources = entries.filter(entry => entry.path.endsWith(".dart"));
  const projects: DartProject[] = [];
  let declaredCount = 0;
  for (const entry of entries.filter(entry => entry.path.endsWith("pubspec.yaml"))) {
    signal.throwIfAborted();
    const root = posix.dirname(entry.path);
    if (!sources.some(file => under(root, file.path) && sourceFolders.has(relative(root, file.path).split("/")[0]))) continue;
    const text = await textOf(snapshot, entry, warn, debit);
    if (text === undefined) continue;
    const project = pubspec(text, root);
    if (!project || looksSensitive(project.name)) { warn("INVALID_PUBSPEC"); continue; }
    declaredCount += project.declaredPackages.length;
    if (declaredCount > maxLabels) throw new ScanError("SCAN_LIMIT");
    projects.push({ ...project, declaredPackages: project.declaredPackages.filter(name => !looksSensitive(name)) });
  }
  if (!projects.length) throw new ScanError("NOT_DART_PROJECT");
  const deepest = [...projects].sort((a, b) => b.root.length - a.root.length);
  const byName = new Map<string, DartProject | null>();
  for (const project of projects) {
    if (byName.has(project.name)) { warn("DUPLICATE_PACKAGE_NAME"); byName.set(project.name, null); }
    else byName.set(project.name, project);
  }
  const external = new Map<string, { name: string; declared: boolean; referenced: boolean }>();
  function addPackage(name: string, source: "declared" | "referenced") {
    const entry = external.get(name) ?? { name, declared: false, referenced: false };
    entry[source] = true;
    external.set(name, entry);
    if (external.size > maxLabels) throw new ScanError("SCAN_LIMIT");
  }
  for (const project of projects) for (const name of project.declaredPackages) if (!byName.has(name)) addPackage(name, "declared");
  const files = [];
  const pending = [];
  let directiveCount = 0;
  for (const entry of sources) {
    signal.throwIfAborted();
    const project = deepest.find(candidate => under(candidate.root, entry.path));
    if (!project) continue;
    const local = relative(project.root, entry.path);
    if (!sourceFolders.has(local.split("/")[0])) continue;
    const text = await textOf(snapshot, entry, warn, debit);
    if (text === undefined) continue;
    const { layer, feature } = classify(local);
    const file = { path: entry.path, project: project.root, layer, feature };
    files.push(file);
    const line = lineLookup(text);
    const located: (DirectiveLocation & { range: SourceRange })[] = [];
    const parsed = dartDirectives(text, directive => located.push({ ...directive,
      range: { startLine: line(directive.start), endLine: line(directive.end - 1) } }));
    observe?.source(file, text, line);
    directiveCount += parsed.directives.length;
    if (directiveCount > limits.edges) throw new ScanError("SCAN_LIMIT");
    if (parsed.partial) warn("PARTIAL_DIRECTIVES");
    pending.push({ from: entry.path, directives: located });
  }
  if (!files.length) throw new ScanError("NOT_DART_PROJECT");
  const knownFiles = new Set(files.map(file => file.path));
  const edges = [];
  const seen = new Set<string>();
  for (const { from, directives } of pending) for (const { uri, kind, range, conditional } of directives) {
    const resolved = target(from, uri, byName);
    const base = { from, kind, range, conditional };
    if (resolved.sdk) {
      observe?.relationship({ ...base, to: uri, scope: "sdk" });
      continue;
    }
    if (resolved.external) {
      addPackage(resolved.external, "referenced");
      observe?.relationship({ ...base, to: `package:${resolved.external}`, scope: "external" });
    } else if (resolved.path && knownFiles.has(resolved.path)) {
      observe?.relationship({ ...base, to: resolved.path, scope: "file" });
      const key = `${from}\0${kind}\0${resolved.path}`;
      if (!seen.has(key)) { seen.add(key); edges.push({ from, to: resolved.path, kind }); }
    } else warn("UNRESOLVED_DIRECTIVE");
  }
  const distribution = Object.fromEntries(layers.map(layer => [layer, 0])) as Record<typeof layers[number], number>;
  const features = new Map<string, { name: string; project: string; files: number; layers: Set<typeof layers[number]> }>();
  for (const file of files) {
    distribution[file.layer]++;
    if (!file.feature) continue;
    const id = `${file.project}/${file.feature}`;
    const feature = features.get(id) ?? { name: file.feature, project: file.project, files: 0, layers: new Set() };
    feature.files++;
    feature.layers.add(file.layer);
    features.set(id, feature);
  }
  return { projects, features: [...features.values()].map(feature => ({ ...feature, layers: [...feature.layers].sort(compareLabels) })),
    layerDistribution: distribution, graph: { files, edges }, externalPackages: [...external.values()].sort((a, b) => compareLabels(a.name, b.name)),
    unclassifiedFiles: files.filter(file => file.layer === "unclassified").map(file => file.path),
    warnings: [...warnings].map(([code, count]) => ({ code, count })),
    counts: { treeEntries: snapshot.entries.length, files: files.length, dependencies: edges.length, directives: directiveCount,
      externalPackages: external.size } };
}
