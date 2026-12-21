import { githubSnapshot } from "./github.js";
import { architectureIntelligence } from "./intelligence.js";
import { mapSnapshot } from "./inventory.js";
import { defaultPolicy, type Policy } from "./policy.js";
import { localSnapshot } from "./local.js";
import { limits, ScanError, type ApprovedSource } from "./snapshot.js";

export async function scanArchitecture(alias: string, source: ApprovedSource, revision: string, options: {
  gitExecutable?: string; request?: typeof fetch; policy?: Policy; signal?: AbortSignal;
}) {
  const deadline = AbortSignal.timeout(limits.milliseconds);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  const open = source.kind === "github" ? githubSnapshot(source.slug, options.request) :
    options.gitExecutable ? localSnapshot(source.path, options.gitExecutable) : undefined;
  if (!open) throw new ScanError("SOURCE_UNAVAILABLE");
  try {
    return await open(revision, signal, async snapshot => {
      const intelligence = architectureIntelligence(snapshot.commit, options.policy ?? defaultPolicy);
      const inventory = await mapSnapshot(snapshot, signal, intelligence.observe);
      signal.throwIfAborted();
      return { repository: { alias, kind: source.kind, identity: source.kind === "github" ? `github.com/${source.slug.toLowerCase()}` : alias,
        commit: snapshot.commit, scannedAt: new Date().toISOString() }, analysis: "dart-lexical" as const, ...inventory,
        intelligence: intelligence.analyze(inventory) };
    });
  } catch (error) {
    if (signal.aborted) throw new ScanError("SCAN_TIMEOUT");
    if (error instanceof ScanError) throw error;
    throw new ScanError("SOURCE_UNAVAILABLE");
  }
}

export type Inventory = Awaited<ReturnType<typeof scanArchitecture>>;
