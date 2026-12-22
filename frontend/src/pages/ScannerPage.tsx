import React, { useState } from "react";
import { AlertCircle, CheckCircle2, FolderGit2, GitCommitHorizontal, Loader2, Play, ShieldCheck } from "lucide-react";
import { validateRepositoryAlias, validateRevision } from "../api/client";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { useConsole } from "../context/ConsoleContext";

const SUGGESTED_ALIASES = ["shop", "shoplite", "fixture"];

export function ScannerPage() {
  const {
    dataMode,
    repositories,
    inventory,
    scanHealth,
    scanLoading,
    scanError,
    activeScanId,
    recentScanIds,
    setActiveScanId,
    runScan,
    provenance
  } = useConsole();

  const [repository, setRepository] = useState("shop");
  const [revision, setRevision] = useState("main");
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    try {
      const safeRepo = validateRepositoryAlias(repository);
      const safeRev = validateRevision(revision);
      await runScan(safeRepo, safeRev);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : "Invalid scan parameters.");
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Read-Only Architecture Scan</CardTitle>
                <CardDescription>
                  Analyze an approved repository alias at an explicit branch or full lowercase commit SHA. Tags, symbolic HEAD, and filesystem paths are not supported.
                </CardDescription>
              </div>
              <Badge variant="outline">
                <ShieldCheck className="h-3 w-3" />
                Read-Only
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="repo-alias" className="text-xs font-medium text-[var(--text-secondary)]">
                    Approved Repository Alias
                  </label>
                  <Input
                    id="repo-alias"
                    value={repository}
                    onChange={(e) => setRepository(e.target.value)}
                    placeholder="e.g. shop"
                    autoComplete="off"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {(dataMode === "preview" ? SUGGESTED_ALIASES : repositories.map(repo => repo.alias)).map((alias) => (
                      <button
                        key={alias}
                        type="button"
                        onClick={() => setRepository(alias)}
                        className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[11px] font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {alias}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="repo-revision" className="text-xs font-medium text-[var(--text-secondary)]">
                    Authorized Revision (Branch / 40-char SHA)
                  </label>
                  <Input
                    id="repo-revision"
                    value={revision}
                    onChange={(e) => setRevision(e.target.value)}
                    placeholder="e.g. main, release/stable, or 40 lowercase hex digits"
                    autoComplete="off"
                  />
                </div>
              </div>

              {(validationError || scanError) && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{validationError ?? scanError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-xs text-[var(--text-muted)]">
                  {dataMode === "preview"
                    ? "Switch to Live Backend mode to execute POST /repository-scans."
                    : "Pinned commit identity is preserved in scan output."}
                </span>
                <Button type="submit" disabled={scanLoading || dataMode === "preview"}>
                  {scanLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  <span>{scanLoading ? "Scanning…" : "Start Architecture Scan"}</span>
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Retained Scan History</CardTitle>
            <CardDescription>Recently loaded scan IDs on this console</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {dataMode === "preview" ? (
              <div className="text-[var(--text-muted)]">Switch to Live Backend mode to browse retained scans.</div>
            ) : recentScanIds.length === 0 ? (
              <div className="text-[var(--text-muted)]">No live scans recorded in this browser yet.</div>
            ) : (
              recentScanIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveScanId(id)}
                  className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left font-mono transition-colors cursor-pointer ${
                    activeScanId === id
                      ? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] hover:bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]"
                  }`}
                >
                  <span className="truncate">{id}</span>
                  {activeScanId === id && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />}
                </button>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Active Scan Receipt & Inventory Summary */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Pinned Snapshot &amp; Inventory Receipt</CardTitle>
              <CardDescription>Immutable commit identity and lexical inventory counts</CardDescription>
            </div>
            <ProvenanceBadge provenance={inventory ? provenance : "unavailable"} />
          </div>
        </CardHeader>
        <CardContent>
          {inventory ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Repository</div>
                  <div className="font-mono font-semibold flex items-center gap-1.5">
                    <FolderGit2 className="h-3.5 w-3.5" />
                    <span>{inventory.repository.alias}</span>
                  </div>
                  <div className="text-[var(--text-muted)] truncate">{inventory.repository.identity}</div>
                </div>

                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Pinned Commit SHA</div>
                  <div className="font-mono font-semibold flex items-center gap-1.5">
                    <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate" title={inventory.repository.commit}>
                      {inventory.repository.commit}
                    </span>
                  </div>
                  <div className="text-[var(--text-muted)]">
                    Scanned: {new Date(inventory.repository.scannedAt).toLocaleString()}
                  </div>
                </div>

                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Health &amp; Policy</div>
                  <div className="font-mono font-semibold">
                    {scanHealth?.score !== null && scanHealth?.score !== undefined
                      ? `${scanHealth.score}/100 (${scanHealth.status})`
                      : "Unavailable"}
                  </div>
                  <div className="text-[var(--text-muted)] truncate">
                    Policy: {scanHealth?.policyId.slice(0, 12) ?? "—"}…
                  </div>
                </div>

                <div className="rounded-md border border-[var(--border-subtle)] p-3 space-y-1">
                  <div className="text-[var(--text-muted)]">Lexical Counts</div>
                  <div className="font-mono font-semibold">
                    {inventory.counts.files} files · {inventory.counts.directives} directives
                  </div>
                  <div className="text-[var(--text-muted)]">
                    {inventory.counts.externalPackages} external packages · {inventory.warnings.length} warnings
                  </div>
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-2">Detected Features</div>
                <div className="flex flex-wrap gap-2">
                  {inventory.features.map((feat) => (
                    <div
                      key={`${feat.project}-${feat.name}`}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] px-3 py-1.5 text-xs"
                    >
                      <span className="font-mono font-semibold">{feat.name}</span>{" "}
                      <span className="text-[var(--text-muted)]">({feat.files} files · {feat.layers.join(", ")})</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No scan inventory loaded. Submit an approved repository alias and revision above to run a read-only scan.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
