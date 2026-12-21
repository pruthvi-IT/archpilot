import { execFileSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { existsSync, realpathSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { dartDirectives, pubspec } from "../src/architecture/dart.js";
import { scanArchitecture } from "../src/architecture/service.js";
import { localHead } from "../src/architecture/local.js";
import { candidatePath, limits, validRevision } from "../src/architecture/snapshot.js";

const gitName = process.platform === "win32" ? "git.exe" : "git";
const gitExecutable = realpathSync((process.env.PATH ?? "").split(delimiter).map(dir => join(dir, gitName))
  .find(path => existsSync(path)) ?? gitName);
let repo: string;
let commit: string;
const marker = "fixture-should-not-be-ingested";

function git(...args: string[]) {
  return execFileSync(gitExecutable, ["-c", "core.hooksPath=./does-not-exist", ...args], { cwd: repo, encoding: "utf8",
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(repo, "no-global-config") }, timeout: 5000 }).trim();
}

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "archpilot-ingest-test-"));
  await cp(resolve("tests/fixtures/flutter_shop"), repo, { recursive: true });
  await writeFile(join(repo, "lib", "secrets.dart"), "export 'package:credential_canary/data.dart';\n");
  await writeFile(join(repo, "lib", "client.g.dart"), "import 'package:generated_canary/data.dart';\n");
  await writeFile(join(repo, "lib", "binary.dart"), Buffer.from([0, 255]));
  await writeFile(join(repo, "lib", "large.dart"), " ".repeat(limits.blob + 1));
  await writeFile(join(repo, "lib", "hidden.dart"), `import 'package:hidden_canary/data.dart';\nconst password = '${marker}';\n`);
  git("init", "--quiet", "--template=", "--initial-branch=main");
  git("add", "--all");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", "commit", "--quiet", "-m", "Synthetic architecture");
  const symlink = gitInputIndex();
  git("update-index", "--add", "--cacheinfo", `120000,${symlink},lib/symlink.dart`);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", "commit", "--quiet", "-m", "Synthetic Git symlink");
  commit = git("rev-parse", "HEAD");
  git("pack-refs", "--all");
  await writeFile(join(repo, "lib", "main.dart"), "import 'package:uncommitted_canary/never.dart';\n");
});

afterAll(async () => { if (repo) await rm(repo, { recursive: true, force: true }); });

function gitInputIndex() {
  return execFileSync(gitExecutable, ["hash-object", "-w", "--stdin"], { cwd: repo,
    input: "../outside-synthetic-target", encoding: "utf8", timeout: 5000 }).trim();
}

const localScan = (revision = "main") => scanArchitecture("shop", { kind: "local", path: repo }, revision, { gitExecutable });

it("maps an immutable packed branch and exact dependencies across two Flutter features without modifying the checkout", async () => {
  const status = git("status", "--porcelain");
  const settings = await readFile(join(repo, ".git", "config"), "utf8");
  const result = await localScan();
  expect(result.repository).toMatchObject({ alias: "shop", identity: "shop", kind: "local", commit });
  expect(new Date(result.repository.scannedAt).toISOString()).toBe(result.repository.scannedAt);
  expect(result.projects).toEqual([{ name: "flutter_shop", root: ".", kind: "flutter", declaredPackages: ["flutter", "flutter_bloc", "flutter_test", "http"] }]);
  expect(result.features).toEqual([
    { name: "cart", project: ".", files: 4, layers: ["data", "domain", "presentation"] },
    { name: "catalog", project: ".", files: 6, layers: ["data", "domain", "presentation"] }
  ]);
  expect(result.layerDistribution).toEqual({ presentation: 3, domain: 5, data: 2, core: 1, shared: 1, unclassified: 2 });
  const c = "lib/features/catalog";
  expect(result.graph.edges).toEqual(expect.arrayContaining([
    { from: `${c}/presentation/catalog_bloc.dart`, to: `${c}/presentation/catalog_events.dart`, kind: "part" },
    { from: `${c}/presentation/catalog_events.dart`, to: `${c}/presentation/catalog_bloc.dart`, kind: "part_of" },
    { from: `${c}/data/http_product_repository.dart`, to: `${c}/domain/product.dart`, kind: "import" },
    { from: "lib/features/cart/domain/cart_repository.dart", to: `${c}/domain/product.dart`, kind: "import" },
    { from: "lib/catalog.dart", to: `${c}/domain/load_catalog.dart`, kind: "export" }
  ]));
  expect(result.unclassifiedFiles).toEqual(["lib/catalog.dart", "lib/main.dart"]);
  expect(result.counts).toMatchObject({ files: 14, dependencies: 22, externalPackages: 4 });
  expect(result.externalPackages).toEqual([{ name: "flutter", declared: true, referenced: true },
    { name: "flutter_bloc", declared: true, referenced: true }, { name: "flutter_test", declared: true, referenced: false },
    { name: "http", declared: true, referenced: true }]);
  expect(result.warnings).toEqual(expect.arrayContaining(["NON_REGULAR_SOURCE", "NON_TEXT_SOURCE", "OVERSIZED_FILE", "REDACTED_SOURCE"]
    .map(code => ({ code, count: 1 }))));
  expect(JSON.stringify(result)).not.toMatch(/canary|outside-synthetic-target|fixture-should-not-be-ingested|lib\/hidden\.dart/);
  expect(git("status", "--porcelain")).toBe(status);
  expect(await readFile(join(repo, ".git", "config"), "utf8")).toBe(settings);
  expect((await localScan(commit)).graph).toEqual(result.graph);
}, 20_000);

it("scans through validated local HTTP routes without disclosing the approved path", async () => {
  const config = loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", ARCHPILOT_REPOSITORY_GIT_EXECUTABLE: gitExecutable,
    ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ shop: { kind: "local", path: repo } }) });
  const app = buildApp(config);
  const headers = { host: "127.0.0.1:3000" };
  try {
    const post = (payload: object, extra = {}) => app.inject({ method: "POST", url: "/repository-scans", headers: { ...headers, ...extra }, payload });
    expect((await post({ repository: "shop", revision: "main", path: repo })).statusCode).toBe(400);
    expect((await post({ repository: "shop", revision: "--help" })).json().error.code).toBe("INVALID_REVISION");
    expect((await post({ repository: "other", revision: "main" })).json().error.code).toBe("REPOSITORY_NOT_APPROVED");
    expect((await post({ repository: "shop", revision: "main" }, { host: "rebind.invalid" })).statusCode).toBe(403);
    expect((await post({ repository: "shop", revision: "main" }, { origin: "http://127.0.0.1:3000" })).statusCode).toBe(403);
    const receipt = await post({ repository: "shop", revision: "main" });
    expect(receipt.statusCode).toBe(201);
    expect(receipt.json().repository.commit).toBe(commit);
    const inventory = await app.inject({ url: receipt.headers.location!, headers });
    expect(inventory.statusCode).toBe(200);
    expect(inventory.json().counts.files).toBe(14);
    expect(inventory.json().analysis).toBe("dart-lexical");
    expect(inventory.body).not.toContain(repo);
    expect((await app.inject({ url: "/repository-scans/bogus", headers })).statusCode).toBe(400);
    expect((await app.inject({ url: "/repository-scans/00000000-0000-0000-0000-000000000000", headers })).statusCode).toBe(404);
  } finally { await app.close(); }
}, 20_000);

it("accepts the temporary-directory spelling and rejects a linked ancestor of the approved repository", async () => {
  const canonical = await realpath(repo);
  expect(await localHead(repo, "main")).toBe(commit);
  expect(await localHead(canonical, "main")).toBe(commit);
  const scratch = await mkdtemp(join(dirname(canonical), "archpilot-linked-ancestor-"));
  const target = join(scratch, "target");
  const nestedRepo = join(target, basename(canonical));
  const link = join(scratch, "link");
  try {
    await mkdir(nestedRepo, { recursive: true });
    await cp(join(canonical, ".git"), join(nestedRepo, ".git"), { recursive: true });
    expect(await localHead(nestedRepo, "main")).toBe(commit);
    await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    const linkedRepo = join(link, basename(canonical));
    expect(await realpath(linkedRepo)).toBe(await realpath(nestedRepo));
    await expect(localHead(linkedRepo, "main")).rejects.toMatchObject({ code: "UNSUPPORTED_REPOSITORY" });
    await expect(scanArchitecture("shop", { kind: "local", path: linkedRepo }, commit, { gitExecutable }))
      .rejects.toMatchObject({ code: "UNSUPPORTED_REPOSITORY" });
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

it("reads plumbing without loading the original Git configuration", async () => {
  const config = join(repo, ".git", "config");
  const original = await readFile(config);
  await writeFile(config, "[invalid configuration\n");
  try { expect((await localScan(commit)).repository.commit).toBe(commit); }
  finally { await writeFile(config, original); }
}, 15_000);

it("rejects corrupted local Git object data even when its replacement has the original size", async () => {
  const oid = git("rev-parse", `${commit}:pubspec.yaml`);
  const object = join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2));
  const original = await readFile(object);
  const mode = (await stat(object)).mode & 0o777;
  const size = Number(git("cat-file", "-s", oid));
  const damaged = deflateSync(Buffer.concat([Buffer.from(`blob ${size}\0`), Buffer.alloc(size, 0x20)]));
  await chmod(object, 0o600);
  try {
    await writeFile(object, damaged);
    await expect(localScan(commit)).rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
  } finally {
    await writeFile(object, original);
    await chmod(object, mode);
  }
}, 15_000);

it("rejects concurrent scans and permits a later scan after failure", async () => {
  const config = loadConfig({ ARCHPILOT_LOG_LEVEL: "silent", ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ shop: remote }) });
  let rejectScan!: (reason: Error) => void;
  let started!: () => void;
  const startedScan = new Promise<void>(resolve => { started = resolve; });
  const scan = vi.fn<typeof scanArchitecture>().mockImplementationOnce(async () => {
    started();
    return new Promise((_, reject) => { rejectScan = reject; });
  }).mockRejectedValue(new Error(marker));
  const app = buildApp(config, { architectureScan: scan });
  try {
    const post = () => app.inject({ method: "POST", url: "/repository-scans", headers: { host: "localhost" },
      payload: { repository: "shop", revision: "main" } });
    const first = post();
    await startedScan;
    expect((await post()).json().error.code).toBe("SCAN_BUSY");
    rejectScan(new Error(marker));
    expect((await first).body).not.toContain(marker);
    expect((await post()).json().error.code).toBe("INTERNAL_ERROR");
    expect(scan).toHaveBeenCalledTimes(2);
  } finally { rejectScan?.(new Error(marker)); await app.close(); }
});

it("does not follow Git object alternates and rejects missing or expression-based revisions", async () => {
  await expect(localScan("missing")).rejects.toMatchObject({ code: "REVISION_NOT_FOUND" });
  await expect(localScan("main^{tree}")).rejects.toMatchObject({ code: "INVALID_REVISION" });
  const alternate = join(repo, ".git", "objects", "info", "alternates");
  await writeFile(alternate, "../../outside-synthetic-objects\n");
  try { await expect(localScan()).rejects.toMatchObject({ code: "UNSUPPORTED_REPOSITORY" }); }
  finally { await rm(alternate); }
});

it.each(["../main", "refs//main", "--help", "main~1", "main.lock", "main..other", "https://github.com/a/b", "main\\branch"])(
  "rejects unsafe revision %s", input => { expect(validRevision(input)).toBe(false); });

it("filters sensitive and generated paths and lexes directives without executing or resolving Dart", () => {
  for (const path of ["../lib/file.dart", "lib/.private/a.dart", "lib/CON.dart", "lib/credentials/local.dart", "lib/feature.g.dart",
    "build/lib/main.dart", "lib\\main.dart", "lib/file.dart:stream", ".env"]) expect(candidatePath(path)).toBe(false);
  expect(candidatePath("packages/shared/lib/feature.dart")).toBe(true);
  expect(dartDirectives(`/* outer /* import 'fake.dart'; */ */\nimport 'a.dart' if (dart.library.io) 'io.dart' as impl;\n` +
    `export r"b.dart" show Foo;\npart 'p.dart';\nconst fake = "import 'fake.dart';";`)).toEqual({ partial: false, directives: [
    { kind: "import", uri: "a.dart" }, { kind: "import", uri: "io.dart" }, { kind: "export", uri: "b.dart" }, { kind: "part", uri: "p.dart" }
  ] });
  expect(dartDirectives("part of shared_library;").partial).toBe(true);
  expect(pubspec("name: example\ndependencies: { sample: {path: ../../outside} }", "."))
    .toEqual({ name: "example", root: ".", kind: "dart", declaredPackages: ["sample"] });
  expect(pubspec("name: example\nname: duplicated", ".")).toBeUndefined();
});

const ghCommit = "a".repeat(40);
const ghTree = "b".repeat(40);
const remote = { kind: "github", slug: "Example/shop" } as const;
function githubFixture({ privateRepo = false, truncated = false, blobFields = {} }: {
  privateRepo?: boolean; truncated?: boolean; blobFields?: Record<string, unknown>;
} = {}) {
  const manifests = [
    { path: "pubspec.yaml", sha: "c".repeat(40), body: "name: sample\n" },
    { path: "lib/main.dart", sha: "d".repeat(40), body: "import 'dart:async';\nvoid main() {}\n" }
  ];
  const request = vi.fn<typeof fetch>().mockImplementation(async url => {
    const { hostname, pathname, search } = new URL(String(url));
    expect(hostname).toBe("api.github.com");
    expect(pathname.startsWith("/repos/Example/shop")).toBe(true);
    const suffix = pathname.slice("/repos/Example/shop".length);
    if (!suffix) return Response.json({ private: privateRepo, visibility: privateRepo ? "private" : "public", full_name: "Example/shop" });
    if (suffix === "/git/ref/heads/release/v1") return Response.json({ ref: "refs/heads/release/v1", object: { type: "commit", sha: ghCommit } });
    if (suffix === `/git/commits/${ghCommit}`) return Response.json({ sha: ghCommit, tree: { sha: ghTree } });
    if (suffix === `/git/trees/${ghTree}` && search === "?recursive=1") return Response.json({ sha: ghTree, truncated,
      tree: manifests.map(({ path, sha, body }) => ({ path, type: "blob", mode: "100644", sha, size: Buffer.byteLength(body) })) });
    const blob = manifests.find(({ sha }) => suffix === `/git/blobs/${sha}`);
    if (blob) {
      const encoded = Buffer.from(blob.body).toString("base64");
      return Response.json({ sha: blob.sha, size: Buffer.byteLength(blob.body), encoding: "base64",
        content: `${encoded.slice(0, 8)}\r\n${encoded.slice(8)}\n`, ...blobFields });
    }
    return new Response(null, { status: 404 });
  });
  return request;
}

it("takes only a public GitHub branch, then fetches the pinned tree's blob IDs without credentials or redirects", async () => {
  const request = githubFixture();
  const result = await scanArchitecture("shop", remote, "release/v1", { request });
  expect(result.repository).toMatchObject({ identity: "github.com/example/shop", commit: ghCommit });
  expect(result.projects[0]).toMatchObject({ name: "sample", kind: "dart" });
  expect(request).toHaveBeenCalledTimes(6);
  for (const [, options] of request.mock.calls) {
    expect(options?.redirect).toBe("error");
    expect(new Headers(options?.headers).has("authorization")).toBe(false);
  }
});

it.each([[{ privateRepo: true }, "UNSUPPORTED_REPOSITORY"], [{ truncated: true }, "SCAN_LIMIT"],
  [{ blobFields: { sha: "e".repeat(40) } }, "SOURCE_UNAVAILABLE"],
  [{ blobFields: { size: -1 } }, "SOURCE_UNAVAILABLE"],
  [{ blobFields: { encoding: "utf-8" } }, "SOURCE_UNAVAILABLE"],
  [{ blobFields: { content: "bm90IGEgYmxvYg==\u0021" } }, "SOURCE_UNAVAILABLE"],
  [{ blobFields: { content: "eA==" } }, "SOURCE_UNAVAILABLE"],
  [{ blobFields: { content: "A".repeat(4096) } }, "SCAN_LIMIT"]] as const)("fails closed on unsupported GitHub snapshots", async (fixture, code) => {
  await expect(scanArchitecture("shop", remote, "release/v1", { request: githubFixture(fixture) })).rejects.toMatchObject({ code });
});

it("accepts a normal absolute local path but rejects network roots and embedded controls", () => {
  const parse = (path: string) => loadConfig({ ARCHPILOT_REPOSITORY_GIT_EXECUTABLE: gitExecutable,
    ARCHPILOT_APPROVED_REPOSITORIES: JSON.stringify({ shop: { kind: "local", path } }) });
  expect(parse(repo).architecture.sources.get("shop")).toEqual({ kind: "local", path: repo });
  for (const path of ["//server/share", "\\\\server\\share", `${repo}\nchild`, `${repo}\0child`]) {
    expect(() => parse(path)).toThrow("ARCHPILOT_APPROVED_REPOSITORIES");
  }
});

it("rejects non-approved origins in config and does not follow an HTTP redirect", async () => {
  expect(() => loadConfig({ ARCHPILOT_APPROVED_REPOSITORIES: '{"bad":{"kind":"github","slug":"https://other.invalid/a/b"}}' }))
    .toThrow("ARCHPILOT_APPROVED_REPOSITORIES");
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://other.invalid" } }));
  await expect(scanArchitecture("shop", remote, "main", { request })).rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
  expect(request).toHaveBeenCalledOnce();
});
