import { candidatePath, limits, ScanError, shaPattern, slugPattern, validRevision, validateTree, type Entry,
  type OpenSnapshot } from "./snapshot.js";

async function readBounded(response: Response, cap: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ScanError(response.status === 404 || response.status === 422 ? "REVISION_NOT_FOUND" : "SOURCE_UNAVAILABLE");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > cap) throw new ScanError("SCAN_LIMIT");
      chunks.push(value);
    }
    return Buffer.concat(chunks, bytes);
  } finally { await reader.cancel().catch(() => undefined); }
}

function githubReader(slug: string, request: typeof fetch) {
  if (!slugPattern.test(slug)) throw new ScanError("UNSUPPORTED_REPOSITORY");
  const prefix = `https://api.github.com/repos/${slug}`;
  return async (suffix: string, cap: number, signal: AbortSignal) => JSON.parse((await readBounded(await request(`${prefix}${suffix}`, {
    redirect: "error", signal, headers: { Accept: "application/vnd.github+json", "User-Agent": "ArchPilot-read-only" }
  }), cap)).toString("utf8"));
}

async function publicRepository(slug: string, get: ReturnType<typeof githubReader>, signal: AbortSignal) {
  const repository = await get("", limits.blob, signal);
  if (repository?.private !== false || repository?.visibility !== "public" || repository?.full_name?.toLowerCase() !== slug.toLowerCase()) {
    throw new ScanError("UNSUPPORTED_REPOSITORY");
  }
}

async function publicHead(branch: string, get: ReturnType<typeof githubReader>, signal: AbortSignal) {
  const ref = await get(`/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`, limits.blob, signal);
  if (ref?.ref !== `refs/heads/${branch}` || ref?.object?.type !== "commit" || typeof ref.object.sha !== "string" || !shaPattern.test(ref.object.sha)) {
    throw new ScanError("REVISION_NOT_FOUND");
  }
  return ref.object.sha as string;
}

export async function githubHead(slug: string, branch: string, signal: AbortSignal, request = globalThis.fetch) {
  if (!validRevision(branch) || shaPattern.test(branch)) throw new ScanError("INVALID_REVISION");
  const get = githubReader(slug, request);
  await publicRepository(slug, get, signal);
  return publicHead(branch, get, signal);
}

export function githubSnapshot(slug: string, request = globalThis.fetch): OpenSnapshot {
  // No caller URL, userinfo, proxy header, GitHub token, submodule fetch or redirect.
  const get = githubReader(slug, request);
  return async (revision, signal, use) => {
    if (!validRevision(revision)) throw new ScanError("INVALID_REVISION");
    await publicRepository(slug, get, signal);
    const commit = shaPattern.test(revision) ? revision : await publicHead(revision, get, signal);
    const resolved = await get(`/git/commits/${commit}`, limits.blob, signal);
    const tree = resolved?.tree?.sha;
    if (resolved?.sha !== commit || typeof tree !== "string" || !shaPattern.test(tree)) throw new ScanError("SOURCE_UNAVAILABLE");
    const result = await get(`/git/trees/${tree}?recursive=1`, limits.tree, signal);
    if (result?.truncated === true) throw new ScanError("SCAN_LIMIT");
    if (result?.sha !== tree || result?.truncated !== false || !Array.isArray(result.tree)) throw new ScanError("SOURCE_UNAVAILABLE");
    if (result.tree.length > limits.entries) throw new ScanError("SCAN_LIMIT");
    const entries = validateTree(result.tree.map((entry: Record<string, unknown> | null): Entry => {
      if (typeof entry?.path !== "string" || typeof entry.sha !== "string" || !shaPattern.test(entry.sha)) {
        throw new ScanError("SOURCE_UNAVAILABLE");
      }
      const regular = entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");
      const size = entry.size;
      if (regular && (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)) throw new ScanError("SOURCE_UNAVAILABLE");
      return { path: entry.path, oid: entry.sha, regular, size: typeof size === "number" ? size : undefined };
    }));
    return use({ commit, entries, async read(entry) {
      if (!entry.regular || entry.size === undefined || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
          entry.size > limits.blob || !candidatePath(entry.path) || !shaPattern.test(entry.oid)) {
        throw new ScanError("SCAN_LIMIT");
      }
      // Fetch by the pinned tree's object ID from the same trusted GitHub API,
      // not by a second host's path plus an application-computed legacy digest.
      const response = await get(`/git/blobs/${entry.oid}`, 2 * entry.size + 2048, signal);
      if (response?.sha !== entry.oid || response.size !== entry.size || response.encoding !== "base64" ||
          typeof response.content !== "string") throw new ScanError("SOURCE_UNAVAILABLE");
      const encoded = response.content.replaceAll(/\r?\n/g, "");
      const blob = Buffer.from(encoded, "base64");
      if (blob.length !== entry.size || blob.toString("base64") !== encoded) throw new ScanError("SOURCE_UNAVAILABLE");
      return blob;
    } });
  };
}
