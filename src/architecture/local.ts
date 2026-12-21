import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { limits, ScanError, shaPattern, validRevision, validateTree, type Entry, type OpenSnapshot } from "./snapshot.js";

const exec = promisify(execFile);
const objectBytesLimit = 512 * 1024 * 1024;
const packName = /^pack-[a-f0-9]{40}\.(?:pack|idx|rev|bitmap|mtimes|keep)$/;

async function trustedDirectory(path: string) {
  let expected = resolve(path);
  if (!(await lstat(expected)).isDirectory()) throw new ScanError("UNSUPPORTED_REPOSITORY");
  const canonical = await realpath(expected);
  if (process.platform !== "win32") {
    if (canonical !== expected) throw new ScanError("UNSUPPORTED_REPOSITORY");
    return canonical;
  }

  // Windows realpath expands DOS short names, including aliases in the runner's TEMP path.
  // Walk only the differing prefix, refusing junctions/symlinks and ancestry redirects.
  let actual = canonical;
  while (actual.toLowerCase() !== expected.toLowerCase()) {
    const parent = dirname(expected);
    if (parent === expected || !(await lstat(parent)).isDirectory()) throw new ScanError("UNSUPPORTED_REPOSITORY");
    const actualParent = await realpath(parent);
    if (dirname(actual).toLowerCase() !== actualParent.toLowerCase()) throw new ScanError("UNSUPPORTED_REPOSITORY");
    expected = parent;
    actual = actualParent;
  }
  return canonical;
}

async function inspectObjects(root: string, signal: AbortSignal) {
  let count = 0;
  let bytes = 0;
  for await (const dir of await opendir(root)) {
    signal.throwIfAborted();
    const path = join(root, dir.name);
    if (!/^(?:[a-f0-9]{2}|pack|info)$/.test(dir.name)) throw new ScanError("UNSUPPORTED_REPOSITORY");
    await trustedDirectory(path);
    for await (const entry of await opendir(path)) {
      signal.throwIfAborted();
      if (++count > limits.localObjects) throw new ScanError("SCAN_LIMIT");
      // Refuse alternates, promisor packs, and object-store extensions rather than following them.
      const allowed = dir.name === "info" ? entry.name === "packs" :
        dir.name === "pack" ? packName.test(entry.name) : /^[a-f0-9]{38}$/.test(entry.name);
      if (!allowed) throw new ScanError("UNSUPPORTED_REPOSITORY");
      const file = await lstat(join(path, entry.name));
      if (!file.isFile() || file.nlink !== 1) throw new ScanError("UNSUPPORTED_REPOSITORY");
      bytes += file.size;
      if (bytes > objectBytesLimit) throw new ScanError("SCAN_LIMIT");
    }
  }
}

async function refFile(path: string, limit: number) {
  try {
    const meta = await lstat(path);
    if (!meta.isFile() || meta.nlink !== 1) throw new ScanError("UNSUPPORTED_REPOSITORY");
    if (meta.size > limit) throw new ScanError("SCAN_LIMIT");
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      if (!(await file.stat()).isFile()) throw new ScanError("UNSUPPORTED_REPOSITORY");
      const buffer = Buffer.alloc(limit + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset > limit) throw new ScanError("SCAN_LIMIT");
      return buffer.toString("utf8", 0, offset);
    } finally { await file.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readBranch(gitDir: string, branch: string) {
  const parts = branch.split("/");
  const filename = parts.pop()!;
  let parent = gitDir;
  let loose: string | undefined;
  try {
    for (const part of ["refs", "heads", ...parts]) parent = await trustedDirectory(join(parent, part));
    loose = await refFile(join(parent, filename), 256);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (loose !== undefined) {
    const oid = loose.trim();
    if (!shaPattern.test(oid)) throw new ScanError("UNSUPPORTED_REPOSITORY");
    return oid;
  }
  const suffix = ` refs/heads/${branch}`;
  const packed = await refFile(join(gitDir, "packed-refs"), limits.tree);
  const oid = packed?.split(/\r?\n/).find(line => line.length === 40 + suffix.length && line.endsWith(suffix))?.slice(0, 40);
  if (!oid || !shaPattern.test(oid)) throw new ScanError("REVISION_NOT_FOUND");
  return oid;
}

function parseTree(bytes: Buffer) {
  const entries: Entry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let offset = 0;
  while (offset < bytes.length) {
    if (entries.length >= limits.entries) throw new ScanError("SCAN_LIMIT");
    const end = bytes.indexOf(0, offset);
    const tab = bytes.indexOf(9, offset);
    if (end < 0 || tab < 0 || tab >= end) throw new ScanError("SOURCE_UNAVAILABLE");
    const match = /^(\d{6}) (blob|tree|commit) ([a-f0-9]{40}) +(-|\d+)$/.exec(bytes.toString("ascii", offset, tab));
    if (!match) throw new ScanError("SOURCE_UNAVAILABLE");
    const [, mode, kind, oid, size] = match;
    let path: string;
    try { path = decoder.decode(bytes.subarray(tab + 1, end)); }
    catch { path = `\0non-utf8-${offset}`; }
    entries.push({ path, oid, regular: kind === "blob" && (mode === "100644" || mode === "100755"),
      size: size === "-" ? undefined : Number(size) });
    offset = end + 1;
  }
  return validateTree(entries);
}

export async function localHead(path: string, branch: string) {
  if (!validRevision(branch) || shaPattern.test(branch)) throw new ScanError("INVALID_REVISION");
  const root = await trustedDirectory(path);
  return readBranch(await trustedDirectory(join(root, ".git")), branch);
}

export function localSnapshot(path: string, gitExecutable: string): OpenSnapshot {
  return async (revision, signal, use) => {
    if (!validRevision(revision)) throw new ScanError("INVALID_REVISION");
    if (!isAbsolute(path) || !isAbsolute(gitExecutable)) throw new ScanError("UNSUPPORTED_REPOSITORY");
    const root = await trustedDirectory(path);
    const gitDir = await trustedDirectory(join(root, ".git"));
    const objects = await trustedDirectory(join(gitDir, "objects"));
    await inspectObjects(objects, signal);
    const commit = shaPattern.test(revision) ? revision : await readBranch(gitDir, revision);
    const temporary = await mkdtemp(join(tmpdir(), "archpilot-ingest-"));
    try {
      // Git sees only our empty admin directory and the vetted object store; no checkout, config, hooks, or index.
      await mkdir(join(temporary, "refs"));
      await mkdir(join(temporary, "objects"));
      await writeFile(join(temporary, "HEAD"), "ref: refs/heads/unused\n");
      const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, HOME: temporary, XDG_CONFIG_HOME: temporary,
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(temporary, "no-config"), GIT_OBJECT_DIRECTORY: objects,
        GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
      const git = async (args: string[], maxBuffer: number, input?: Buffer) => {
        try {
          const command = exec(gitExecutable, ["--git-dir", temporary, "-c", "core.commitGraph=false", ...args], {
            cwd: temporary, env, signal, timeout: 10_000, maxBuffer, encoding: "buffer", windowsHide: true
          });
          const stdin = command.child.stdin;
          if (stdin) {
            // The process may close its pipe on early failure; the child result is authoritative.
            stdin.on("error", () => undefined);
            stdin.end(input);
          }
          return (await command).stdout;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new ScanError("SCAN_LIMIT");
          signal.throwIfAborted();
          throw new ScanError("SOURCE_UNAVAILABLE");
        }
      };
      const type = await git(["cat-file", "-t", commit], 256).catch(error => {
        if (signal.aborted || !(error instanceof ScanError) || error.code !== "SOURCE_UNAVAILABLE") throw error;
        throw new ScanError("REVISION_NOT_FOUND");
      });
      if (type.toString().trim() !== "commit") throw new ScanError("REVISION_NOT_FOUND");
      const verifyObject = async (kind: "commit" | "blob", oid: string, bytes: Buffer) => {
        // Use the configured Git's native object verification for legacy Git IDs.
        // No -w, filters, repository config, or application-level SHA-1 digest.
        const computed = await git(["hash-object", "-t", kind, "--stdin", "--no-filters"], 256, bytes);
        if (computed.toString("ascii").trim() !== oid) throw new ScanError("SOURCE_UNAVAILABLE");
      };
      await verifyObject("commit", commit, await git(["cat-file", "commit", commit], limits.blob));
      const entries = parseTree(await git(["ls-tree", "-rltz", "--full-tree", commit], limits.tree));
      return await use({ commit, entries, async read(entry) {
        if (!entry.regular || entry.size === undefined || !Number.isSafeInteger(entry.size) || entry.size > limits.blob ||
            !shaPattern.test(entry.oid)) throw new ScanError("SCAN_LIMIT");
        const blob = await git(["cat-file", "blob", entry.oid], limits.blob);
        if (blob.length !== entry.size) throw new ScanError("SOURCE_UNAVAILABLE");
        await verifyObject("blob", entry.oid, blob);
        return blob;
      } });
    } finally { await rm(temporary, { recursive: true, force: true }); }
  };
}
