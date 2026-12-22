import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { cycles } from "../src/architecture/cycles.js";
import { architectureIntelligence } from "../src/architecture/intelligence.js";
import { mapSnapshot } from "../src/architecture/inventory.js";
import { parsePolicy } from "../src/architecture/policy.js";
import { results } from "../src/architecture/results.js";
import { ruleIds } from "../src/architecture/rules.js";
import { scanArchitecture } from "../src/architecture/service.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

const gitName = process.platform === "win32" ? "git.exe" : "git";
const gitExecutable = realpathSync((process.env.PATH ?? "").split(delimiter).map(dir => join(dir, gitName))
  .find(path => existsSync(path)) ?? gitName);
const fixturePolicy = {
  thresholds: { fanOut: 4, classLines: 16, functionLines: 8, widgetLines: 12, duplicateTokens: 20,
    businessBranches: 2, widgetConstructors: 4, widgetBranches: 2 },
  classification: [{ path: "lib/main.dart", layer: "core", role: "composition" }, { path: "lib/catalog.dart", layer: "domain" }],
  featureAllowances: [{ from: "lib/features/cart", to: "lib/features/catalog/domain/product.dart", reason: "Cart uses the catalog public value type." }]
};
const checkout = "lib/features/cart/presentation/checkout_page.dart";
const bridge = "lib/features/catalog/data/checkout_bridge.dart";
const summary = "lib/features/cart/presentation/cart_summary.dart";
let repo: string;
let baseCommit: string;
let issueCommit: string;

function git(...args: string[]) {
  return execFileSync(gitExecutable, ["-c", "core.hooksPath=./no-hooks", "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example",
    ...args], { cwd: repo, encoding: "utf8", timeout: 5000, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(repo, "no-global-config") } }).trim();
}

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "archpilot-step6-test-"));
  const fixture = resolve("tests/fixtures/flutter_shop");
  await cp(join(fixture, "lib"), join(repo, "lib"), { recursive: true });
  await cp(join(fixture, "pubspec.yaml"), join(repo, "pubspec.yaml"));
  git("init", "--quiet", "--template=", "--initial-branch=main");
  git("add", "--all");
  git("commit", "--quiet", "-m", "Compliant baseline");
  baseCommit = git("rev-parse", "HEAD");
  await cp(join(fixture, "step6", "lib"), join(repo, "lib"), { recursive: true });
  git("add", "--all");
  git("commit", "--quiet", "-m", "Introduce synthetic architecture issues");
  issueCommit = git("rev-parse", "HEAD");
  await writeFile(join(repo, checkout), "// uncommitted-worktree-canary\n");
}, 15_000);

afterAll(async () => { if (repo) await rm(repo, { recursive: true, force: true }); });

it("finds all structural and advisory rules on the committed fixture and none on its compliant baseline", async () => {
  const scan = (revision: string) => scanArchitecture("shop", { kind: "local", path: repo }, revision,
    { gitExecutable, policy: parsePolicy(fixturePolicy) });
  const checkoutBefore = await readFile(join(repo, checkout), "utf8");
  const treeBefore = git("status", "--porcelain");
  const baseline = await scan(baseCommit);
  const current = await scan("main");
  const repeat = await scan(issueCommit);
  expect(baseline.repository.commit).toBe(baseCommit);
  expect(current.repository.commit).toBe(issueCommit);
  expect(baseline.intelligence.findings).toEqual([]);
  expect(baseline.intelligence.health).toMatchObject({ status: "complete", score: 100 });
  expect(current.intelligence).toEqual(repeat.intelligence);
  const { findings, summary: counts, health } = current.intelligence;
  expect(Object.fromEntries(ruleIds.map(id => [id, findings.filter(finding => finding.ruleId === id).length]))).toEqual({
    AP001: 3, AP002: 2, AP003: 1, AP004: 1, AP005: 2, AP006: 1, AP007: 1, AP008: 1, AP009: 3, AP010: 1, AP011: 2,
    AP101: 2, AP102: 1, AP103: 1, AP104: 1
  });
  expect(new Set(findings.map(finding => finding.fingerprint)).size).toBe(findings.length);
  expect(findings.every(finding => finding.commit === issueCommit && /^[a-f0-9]{64}$/.test(finding.fingerprint) &&
    finding.range.startLine >= 1 && finding.range.endLine >= finding.range.startLine && finding.impact && finding.recommendation)).toBe(true);
  expect(findings.find(finding => finding.ruleId === "AP011" && finding.relationships[0]?.to === "package:http"))
    .toMatchObject({ path: checkout, range: { startLine: 2, endLine: 2 }, category: "confirmed" });
  expect(findings.find(finding => finding.ruleId === "AP003")?.relationships.map(edge => [edge.from, edge.to]))
    .toEqual([[checkout, bridge], [bridge, checkout]]);
  expect(findings.filter(finding => finding.ruleId === "AP101")).toHaveLength(2);
  expect(findings.filter(finding => finding.ruleId.startsWith("AP1")).every(finding => finding.category === "advisory")).toBe(true);
  expect(counts).toEqual({ confirmed: { info: 0, low: 0, medium: 8, high: 10, critical: 0 },
    advisory: { info: 0, low: 4, medium: 1, high: 0, critical: 0 } });
  expect(health).toMatchObject({ status: "complete", score: 38, observedScore: 38, points: 112, coverage: { analyzedFiles: 18 } });
  expect(findings.some(finding => finding.path === summary)).toBe(false);
  expect(JSON.stringify(current)).not.toMatch(/uncommitted-worktree-canary|var subtotal|Synthetic architecture/);
  expect(git("status", "--porcelain")).toBe(treeBefore);
  expect(await readFile(join(repo, checkout), "utf8")).toBe(checkoutBefore);
}, 40_000);

it("exposes schema-validated findings and health through the local retained scan, without changing the inventory response", async () => {
  const config = loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", ARCHPILOT_REPOSITORY_GIT_EXECUTABLE: gitExecutable,
    ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ shop: { kind: "local", path: repo } }),
    ARCHPILOT_ARCHITECTURE_POLICIES: JSON.stringify({ shop: fixturePolicy }) });
  const app = buildApp(config);
  const headers = { host: "127.0.0.1" };
  try {
    const receipt = await app.inject({ method: "POST", url: "/repository-scans", headers, payload: { repository: "shop", revision: issueCommit } });
    expect(receipt.statusCode).toBe(201);
    const get = (path: string, extra = {}) => app.inject({ url: path, headers: { ...headers, ...extra } });
    const url = receipt.headers.location!;
    expect((await get(url)).json()).not.toHaveProperty("intelligence");
    const findings = await get(`${url}/findings`);
    const health = await get(`${url}/health`);
    expect(findings.statusCode).toBe(200);
    expect(health.statusCode).toBe(200);
    expect(findings.json()).toMatchObject({ commit: issueCommit, policyId: parsePolicy(fixturePolicy).id, truncated: false,
      findings: expect.arrayContaining([expect.objectContaining({ category: "advisory", commit: issueCommit })]) });
    expect(health.json()).toMatchObject({ commit: issueCommit, score: 38, summary: findings.json().summary });
    expect(findings.body + health.body).not.toContain(repo);
    expect((await get(`${url}/findings`, { origin: "http://127.0.0.1" })).statusCode).toBe(403);
    expect((await get("/repository-scans/bogus/health")).statusCode).toBe(400);
    for (const child of ["findings", "health"]) {
      const missing = await get(`/repository-scans/00000000-0000-0000-0000-000000000000/${child}`);
      expect(missing.json().error.code).toBe("SCAN_NOT_FOUND");
    }
  } finally { await app.close(); }
}, 20_000);

const sample = "a".repeat(40);
async function analyze(sources: Record<string, string>, policy: unknown = {}, commit = sample) {
  const bytes = new Map(Object.entries({ "pubspec.yaml": "name: demo\n", ...sources }).map(([path, text]) => [path, Buffer.from(text)]));
  const entries = [...bytes].map(([path, data]) => ({ path, oid: path, regular: true, size: data.length }));
  const intelligence = architectureIntelligence(commit, parsePolicy(policy));
  const inventory = await mapSnapshot({ commit, entries, read: async entry => bytes.get(entry.oid)! }, new AbortController().signal,
    intelligence.observe);
  return { inventory, ...intelligence.analyze(inventory) };
}

it("distinguishes protected domain paths, a legitimate exception, and path-segment lookalikes", async () => {
  const view = "lib/ui/page.dart";
  const service = "lib/internal/service.dart";
  const result = await analyze({
    [view]: "import '../internal/service.dart';\nimport '../internal/other.dart';\nimport '../internality/contract.dart';\n",
    [service]: "class Adapter {}", "lib/internal/other.dart": "class Other {}", "lib/internality/contract.dart": "class Contract {}"
  }, {
    allowedLayers: { presentation: ["domain", "data"] },
    classification: [{ path: "lib/ui", layer: "presentation", feature: "a" }, { path: "lib/internal", layer: "data", feature: "b" },
      { path: "lib/internality", layer: "domain", feature: "b" }, { path: service, role: "repositoryImplementation" }],
    domainBoundaries: [{ from: "lib/ui", to: "lib/internality", reason: "Only the dedicated domain entry point is supported." }],
    featureAllowances: [{ from: view, to: "lib/internal", reason: "Migration adapters stay visible until the migration completes." }],
    exceptions: [{ rule: "AP002", from: view, to: service, reason: "Reviewed direct read model during migration." },
      { rule: "AP006", from: view, to: service, reason: "Temporary migration adapter permit." }],
    rules: { AP002: { severity: "low", confidence: 0.85 }, AP103: { enabled: false } }
  });
  const findings = result.findings.map(finding => `${finding.ruleId}:${finding.relationships[0].to}`).sort();
  expect(findings).toEqual(["AP002:lib/internal/other.dart", "AP002:lib/internality/contract.dart", "AP005:lib/internality/contract.dart"]);
  expect(result.findings.find(finding => finding.ruleId === "AP002")).toMatchObject({ severity: "low", confidence: 0.85 });
  expect(result.health.disabledRules).toEqual(["AP103"]);
});

it("does not infer cycles from part pairs or conditional alternatives, but reports a feature cycle without a file cycle", async () => {
  const result = await analyze({
    "lib/core/a.dart": "import 'stub.dart' if (dart.library.io) 'b.dart';\npart 'p.dart';\nclass A {}",
    "lib/core/b.dart": "import 'a.dart';\nclass B {}",
    "lib/core/p.dart": "part of 'a.dart';\nclass P {}",
    "lib/core/stub.dart": "class Stub {}",
    "lib/features/alpha/domain/a.dart": "import '../../beta/domain/a.dart';",
    "lib/features/alpha/domain/b.dart": "class Alpha {}",
    "lib/features/beta/domain/a.dart": "class Beta {}",
    "lib/features/beta/domain/b.dart": "export '../../alpha/domain/b.dart';"
  }, { featureAllowances: [{ from: "lib/features/alpha", to: "lib/features/beta", reason: "Shared API during transition." }] });
  expect(result.inventory.graph.edges.some(edge => edge.kind === "part_of")).toBe(true);
  expect(result.inventory.graph.edges.some(edge => edge.from === "lib/core/a.dart" && edge.to === "lib/core/b.dart")).toBe(true);
  expect(result.findings.some(finding => finding.ruleId === "AP003")).toBe(false);
  expect(result.findings.filter(finding => finding.ruleId === "AP004")).toMatchObject([{ evidence: { observed: 2 } }]);
  expect(result.findings.filter(finding => finding.ruleId === "AP005")).toMatchObject([{ path: "lib/features/beta/domain/b.dart" }]);
  expect(result.health.coverage.conditionalRelationships).toBe(2);
});

it("collates SCC labels without moving the witness origin, including collation ties", () => {
  const first = { from: "Zeta", to: "é", evidence: "first" };
  const second = { from: "é", to: "e\u0301", evidence: "second" };
  const third = { from: "e\u0301", to: "Zeta", evidence: "third" };
  const expected = [{ component: ["e\u0301", "é", "Zeta"], witness: ["first", "second", "third"] }];
  expect(cycles([first, second, third])).toEqual(expected);
  expect(cycles([third, second, first])).toEqual(expected);
});

it("emits only real cycles for empty, acyclic and self-loop components", () => {
  expect(cycles([])).toEqual([]);
  expect(cycles([{ from: "a", to: "b", evidence: "acyclic" }, { from: "b", to: "b", evidence: "self" }]))
    .toEqual([{ component: ["b"], witness: ["self"] }]);
});

it("keeps v1 file and feature cycle fingerprints, witnesses and score for mixed-case paths", async () => {
  const upper = "lib/features/Zeta/domain/a.dart";
  const lower = "lib/features/alpha/domain/b.dart";
  const { findings, health } = await analyze({
    [lower]: "import '../../Zeta/domain/a.dart';",
    [upper]: "import '../../alpha/domain/b.dart';",
    "lib/core/standalone.dart": "class Standalone {}"
  });
  for (const [ruleId, fingerprint] of [
    ["AP003", "e06c0373e888accc00dbd43dd22cd2718a0d03232f3f01cea07b0e73322f233a"],
    ["AP004", "8d34e9239a158604f9210605bef79b463d41942f7a9cdaae3b2cae83782e699d"]
  ]) {
    const finding = findings.find(candidate => candidate.ruleId === ruleId);
    expect(finding).toMatchObject({ fingerprint, path: upper, evidence: { observed: 2 } });
    expect(finding?.relationships.map(({ from, to }) => [from, to])).toEqual([[upper, lower], [lower, upper]]);
  }
  expect(health).toMatchObject({ status: "complete", points: 24, score: 20 });
});

it("collates package labels without changing the persisted v1 policy identity", async () => {
  const packageNames = ["a_b", "ab", "a0"];
  const policy = parsePolicy({ infrastructurePackages: packageNames });
  expect(policy.infrastructurePackages).toEqual(["a0", "a_b", "ab"]);
  expect(policy.id).toBe("207462223e16f6d2a5045c7efee12928a42c04b69b2665a66fb00d34230a15ef");
  const { inventory } = await analyze({
    "pubspec.yaml": "name: demo\ndependencies:\n  ab: any\n  a0: any\n  a_b: any\n",
    "lib/core/sample.dart": "class Sample {}"
  });
  expect(inventory.projects[0].declaredPackages).toEqual(["a_b", "a0", "ab"]);
  expect(inventory.externalPackages.map(({ name }) => name)).toEqual(["a_b", "a0", "ab"]);
});

it("recognizes widget imports and ranges conservatively and never treats comments, strings or abstract contracts as evidence", async () => {
  const real = "lib/presentation/real.dart";
  const fake = "lib/presentation/fake.dart";
  const localWidget = "lib/presentation/local.dart";
  const raw = {
    [real]: "import 'package:flutter/widgets.dart' as f show StatelessWidget;\r\nimport\r\n 'package:http/http.dart';\r\n" +
      "import '../core/network/port.dart';\r\nclass Real extends f.StatelessWidget { Widget build(BuildContext ctx) => const Text('safe'); }",
    "lib/core/network/port.dart": "abstract interface class Port { void send(); }",
    [fake]: "import 'package:flutter/widgets.dart' hide StatelessWidget;\nimport 'package:http/http.dart';\n" +
      "// class MadeUp extends StatelessWidget {}\nconst example = 'class MadeUp extends StatelessWidget {}';\n" +
      "class Normal<T extends StatelessWidget> {}",
    [localWidget]: "import 'package:flutter/widgets.dart';\nimport 'package:http/http.dart';\n" +
      "class StatelessWidget {}\nclass Local extends StatelessWidget {}",
    "lib/presentation/uses_contract.dart": "import '../data/remote_repository.dart';\nclass Use {}",
    "lib/data/remote_repository.dart": "abstract interface class RemoteRepository { void run(); }"
  };
  const result = await analyze(raw);
  expect(result.findings.filter(finding => ["AP006", "AP011"].includes(finding.ruleId))).toMatchObject([
    { ruleId: "AP011", path: real, range: { startLine: 2, endLine: 3 }, relationships: [{ scope: "external", to: "package:http" }] }
  ]);
  const suppressed = await analyze(raw, { exceptions: [{ rule: "AP011", from: real, to: "package:http", reason: "Approved embedded service integration." }] });
  expect(suppressed.findings.some(finding => finding.ruleId === "AP011")).toBe(false);
});

it("keeps fingerprints across source line drift and filters a removed edge from a new snapshot", async () => {
  const path = "lib/presentation/page.dart";
  const repoFile = "lib/data/storage.dart";
  const raw = { [path]: "import '../data/storage.dart';\nclass Page {}", [repoFile]: "class Storage {}" };
  const first = await analyze(raw);
  const shifted = await analyze({ ...raw, [path]: "// header\n\n" + raw[path] }, {}, "b".repeat(40));
  expect(first.findings).toHaveLength(2);
  expect(first.findings.map(finding => finding.fingerprint)).toEqual(shifted.findings.map(finding => finding.fingerprint));
  expect(shifted.findings.every(finding => finding.range.startLine === 3 && finding.commit === "b".repeat(40))).toBe(true);
  expect((await analyze({ ...raw, [path]: "class Page {}" })).findings).toEqual([]);
});

it("marks missing evidence separately, records exclusions and never returns secret-bearing content", async () => {
  const result = await analyze({
    "lib/core/incomplete.dart": "import 'missing.dart';\nString display() => '${(5]}';",
    "lib/core/skip.dart": "import '../domain/user.dart';\nclass Skip {}",
    "lib/core/hidden.dart": "const password = 'synthetic-canary-secret';",
    "lib/domain/user.dart": "class User {}",
    "lib/unknown.dart": "class OddLayout {}",
    "test/example.dart": "void example() {}"
  }, { exclusions: [{ path: "lib/core/skip.dart", reason: "Retired compatibility shim tracked separately." }] });
  expect(result.findings).toEqual([]);
  expect(result.health).toMatchObject({ status: "incomplete", score: null, observedScore: 100,
    reasons: ["INVENTORY_WARNINGS", "UNCLASSIFIED_FILES", "PARTIAL_DECLARATIONS"],
    coverage: { analyzedFiles: 3, excludedFiles: 1, unclassifiedFiles: 1, partialDeclarationFiles: 1, outOfScopeFiles: 1 } });
  expect(result.health.warnings).toEqual(expect.arrayContaining([{ code: "REDACTED_SOURCE", count: 1 }, { code: "UNRESOLVED_DIRECTIVE", count: 1 }]));
  expect(JSON.stringify(result)).not.toMatch(/canary|hidden\.dart|missing\.dart/);
  const empty = await analyze({ "lib/core/one.dart": "class One {}" }, { exclusions: [{ path: "lib", reason: "Review omitted during migration." }] });
  expect(empty.health).toMatchObject({ status: "incomplete", score: null, observedScore: null, reasons: ["NO_ANALYZED_FILES"] });
});

it("skips generated line comments, not marker text in code or outside the bounded prefix", async () => {
  const { inventory } = await analyze({
    "lib/core/generated_header.dart": "\r\n\t // gEnErAtEd CoDe\r\nclass Generated {}",
    "lib/core/generated_later.dart": "// a note\n  // Do Not Modify\nclass GeneratedLater {}",
    "lib/core/quoted.dart": "const message = ' // GENERATED CODE';\nclass Quoted {}",
    "lib/core/beyond.dart": " ".repeat(512) + "// GENERATED CODE\nclass Beyond {}"
  });
  expect(inventory.graph.files.map(file => file.path)).toEqual(["lib/core/beyond.dart", "lib/core/quoted.dart"]);
  expect(inventory.warnings).toEqual([{ code: "UNSAFE_OR_EXCLUDED", count: 2 }]);
});

it("skips nested field expressions and resumes measurement at the next declaration", async () => {
  const { findings, health } = await analyze({ "lib/core/nested.dart": `class Nested {
  final values = {'items': [1, 2, 3].map((item) { return item + 1; })};
  int measure() {
    return 2;
  }
}` }, { thresholds: { functionLines: 2 } });
  expect(health.status).toBe("complete");
  expect(findings).toMatchObject([{ ruleId: "AP009", range: { startLine: 3, endLine: 5 } }]);
});

it("measures declarations around nested string interpolation and plain enums without inventing directive edges", async () => {
  const result = await analyze({ "lib/core/prices.dart": [
    "enum Sort { featured, priceLow, }",
    "class Display {",
    "  String price(int amount) {",
    "    final label = 'amount $amount';",
    "    return '${amount < 0 ? '-' : ''}\\$${{'price': label}['price']}';",
    "  }",
    "}",
    "String nested(int number) => '${'value $number'}';"
  ].join("\n") }, { thresholds: { functionLines: 2 } });
  expect(result.health).toMatchObject({ status: "complete", coverage: { partialDeclarationFiles: 0 } });
  expect(result.inventory.graph.edges).toEqual([]);
  expect(result.findings).toMatchObject([{ ruleId: "AP009", range: { startLine: 3, endLine: 6 } }]);
});

it("still reports interpolated directive URIs and unmeasured enhanced enums as incomplete", async () => {
  const result = await analyze({
    "lib/core/uri.dart": "import '${dir}/target.dart';\nclass A {}",
    "lib/core/enhanced.dart": "enum Sort { low(1); const Sort(this.rank); final int rank; }",
    "lib/core/broken.dart": "String empty() => '${/* missing expression */}';"
  });
  expect(result.inventory.graph.edges).toEqual([]);
  expect(result.health).toMatchObject({ status: "incomplete", score: null, coverage: { partialDeclarationFiles: 2 },
    reasons: ["INVENTORY_WARNINGS", "PARTIAL_DECLARATIONS"] });
});

it.each(["import", "export"])("keeps the readable conditional %s alternative conditional when the default URI is opaque", async kind => {
  const result = await analyze({
    "lib/core/a.dart": `${kind} '\${directory}/stub.dart' if (dart.library.io) 'b.dart';\nclass A {}`,
    "lib/core/b.dart": "import 'a.dart';\nclass B {}"
  });
  expect(result.inventory.graph.edges).toMatchObject([
    { from: "lib/core/a.dart", to: "lib/core/b.dart", kind },
    { from: "lib/core/b.dart", to: "lib/core/a.dart", kind: "import" }
  ]);
  expect(result.health).toMatchObject({ status: "incomplete", reasons: ["INVENTORY_WARNINGS"], coverage: { conditionalRelationships: 1 } });
  expect(result.findings.map(item => item.ruleId)).not.toContain("AP003");
});

it("classifies only the named application entry and composition root without excusing a feature dependency", async () => {
  const files = {
    "lib/main.dart": "import 'app/shoplite_app.dart';\nvoid main() {}",
    "lib/app/shoplite_app.dart": "import '../features/catalogue/data/repository.dart';\nclass App {}",
    "lib/app/other.dart": "class Other {}",
    "lib/features/catalogue/data/repository.dart": "class ProductRepository {}",
    "lib/features/catalogue/presentation/home.dart": "import '../data/repository.dart';\nclass Home {}"
  };
  const classification = [
    { path: "lib/main.dart", layer: "core" },
    { path: "lib/app/shoplite_app.dart", layer: "core" }
  ];
  const baseline = await analyze(files, { classification });
  const result = await analyze(files, { classification: classification.map(entry => ({ ...entry, role: "composition" })) });
  expect(result.health).toMatchObject({ status: "incomplete", score: null, reasons: ["UNCLASSIFIED_FILES"], coverage: { unclassifiedFiles: 1 } });
  const compositionFindings = baseline.findings.filter(item => item.path === "lib/app/shoplite_app.dart");
  expect(compositionFindings.map(item => item.ruleId)).toEqual(["AP001"]);
  expect(result.findings.map(item => item.fingerprint)).toEqual(baseline.findings
    .filter(item => item.path !== "lib/app/shoplite_app.dart").map(item => item.fingerprint));
  expect(result.findings).toEqual(expect.arrayContaining([expect.objectContaining({ ruleId: "AP002", path: "lib/features/catalogue/presentation/home.dart" })]));
});

it("has exact declaration thresholds and separates getters, setters, generic methods and local callbacks", async () => {
  const result = await analyze({ "lib/core/generic.dart": `class Utility {
  int get value {
    return 0;
  }
  set value(int next) {
    print(next);
  }
  T pick<T extends Object>(T item) {
    final callback = () {
      print(item);
    };
    callback();
    return item;
  }
  int limit() {
    return 2;
  }
}` }, { thresholds: { functionLines: 3 } });
  expect(result.health.status).toBe("complete");
  expect(result.findings).toMatchObject([{ ruleId: "AP009", range: { startLine: 8, endLine: 14 }, evidence: { observed: 7, threshold: 3 } }]);
});

it("does not count duplicate retention against the cap or treat truncated findings as a complete scan", () => {
  const report = results(sample, parsePolicy({}));
  const range = { startLine: 1, endLine: 1 };
  const coverage = { analyzedFiles: 1, outOfScopeFiles: 0, excludedFiles: 0, unclassifiedFiles: 0,
    partialDeclarationFiles: 0, conditionalRelationships: 0, truncated: false };
  for (let i = 0; i < 4000; i++) report.emit("AP009", "lib/core/app.dart", range, [String(i)], { detail: "Measured span." });
  report.emit("AP009", "lib/core/app.dart", range, ["0"], { detail: "Same finding." });
  expect(report.finish(coverage, []).health.coverage.truncated).toBe(false);
  report.emit("AP009", "lib/core/app.dart", range, ["overflow"], { detail: "Measured span." });
  const truncated = report.finish(coverage, []);
  expect(truncated.findings).toHaveLength(4000);
  expect(truncated.health).toMatchObject({ status: "incomplete", score: null, observedScore: 0, reasons: ["RESULT_LIMIT"] });
});

it.each([null, { wrongKey: true }, { allowedLayers: { data: ["invalid"] } }, { allowedLayers: null },
  { thresholds: { fanOut: "5" } }, { thresholds: { duplicateTokens: 2 } }, { exceptions: [{ rule: "AP001", from: "../lib", reason: "Not safe." }] },
  { exceptions: [{ rule: "AP104", from: "lib", to: "lib/ui", reason: "Wrong selector." }] },
  { exclusions: [{ path: "lib" }] }, { rules: { AP101: { confidence: 0.99 } } },
  { classification: [{ path: "lib", layer: "core" }, { path: "lib", layer: "shared" }] }])("rejects invalid startup policy without echoing values (%j)", policy => {
  expect(() => loadConfig({ ARCHPILOT_APPROVED_REPOSITORIES: '{"shop":{"kind":"github","slug":"example/shop"}}',
    ARCHPILOT_ARCHITECTURE_POLICIES: JSON.stringify({ shop: policy }) })).toThrow("ARCHPILOT_ARCHITECTURE_POLICIES must contain valid policies keyed by approved repository alias.");
});

it("will not accept a policy for an unapproved alias or use configuration from the scanned repository", async () => {
  expect(() => loadConfig({ ARCHPILOT_ARCHITECTURE_POLICIES: '{"shop":{}}' })).toThrow("ARCHPILOT_ARCHITECTURE_POLICIES");
  const result = await analyze({ "lib/presentation/a.dart": "import '../data/b.dart';", "lib/data/b.dart": "class B {}",
    "archpilot.json": '{"allowedLayers":{"presentation":["data"]}}' });
  expect(result.findings.map(finding => finding.ruleId).sort()).toEqual(["AP001", "AP002"]);
});
