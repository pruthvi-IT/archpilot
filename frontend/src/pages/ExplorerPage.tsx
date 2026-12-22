import { useMemo, useState } from "react";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  type Edge,
  type Node
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertTriangle, Search, ShieldAlert } from "lucide-react";
import { ProvenanceBadge } from "../components/ProvenanceBadge";
import { Badge } from "../components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input, Select } from "../components/ui/input";
import { useConsole } from "../context/ConsoleContext";
import { layers, type Category, type InventoryResponse, type Severity } from "../types/archpilot";

type GraphMode = "layer" | "feature";

const CYCLE_RULES = new Set(["AP003", "AP004"]);
const FORBIDDEN_RULES = new Set(["AP001", "AP002", "AP005", "AP006", "AP011"]);

function edgeKey({ from, to, kind }: InventoryResponse["graph"]["edges"][number]) {
  return JSON.stringify([from, to, kind]);
}

function compareLabels(a: string, b: string) {
  // Fix the display locale and break collation ties independently of input order.
  const order = a.localeCompare(b, "en");
  if (order !== 0 || a === b) return order;
  return a < b ? -1 : 1;
}

function severityVariant(sev: Severity): "danger" | "warning" | "info" | "secondary" {
  if (sev === "critical" || sev === "high") return "danger";
  if (sev === "medium") return "warning";
  if (sev === "low") return "info";
  return "secondary";
}

export function ExplorerPage() {
  const { inventory, findings, provenance } = useConsole();
  const [graphMode, setGraphMode] = useState<GraphMode>("layer");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | Category>("all");
  const [severityFilter, setSeverityFilter] = useState<"all" | Severity>("all");
  const [ruleFilter, setRuleFilter] = useState<string>("all");

  const { cycleEdges, forbiddenEdges } = useMemo(() => {
    const cycles = new Set<string>();
    const forbidden = new Set<string>();
    if (!findings) return { cycleEdges: cycles, forbiddenEdges: forbidden };
    for (const finding of findings.findings) {
      for (const rel of finding.relationships) {
        if (rel.scope !== "file") continue;
        const key = edgeKey(rel);
        if (CYCLE_RULES.has(finding.ruleId)) cycles.add(key);
        else if (FORBIDDEN_RULES.has(finding.ruleId)) forbidden.add(key);
      }
    }
    return { cycleEdges: cycles, forbiddenEdges: forbidden };
  }, [findings]);

  const { nodes, edges } = useMemo(() => {
    if (!inventory) return { nodes: [] as Node[], edges: [] as Edge[] };

    const files = inventory.graph.files;
    const groups = new Map<string, typeof files>();

    for (const file of files) {
      const groupKey = graphMode === "layer" ? file.layer : file.feature ?? "unassigned";
      const bucket = groups.get(groupKey) ?? [];
      bucket.push(file);
      groups.set(groupKey, bucket);
    }

    const sortedKeys =
      graphMode === "layer"
        ? layers.filter((layer) => groups.has(layer))
        : [...groups.keys()].sort(compareLabels);

    const builtNodes: Node[] = [];
    sortedKeys.forEach((groupKey, colIndex) => {
      const items = groups.get(groupKey) ?? [];
      items.forEach((file, rowIndex) => {
        const shortName = file.path.split("/").pop() ?? file.path;
        builtNodes.push({
          id: file.path,
          position: { x: colIndex * 260, y: rowIndex * 92 + 24 },
          data: {
            label: (
              <div className="text-left">
                <div className="font-mono text-[11px] font-semibold truncate max-w-[190px]" title={file.path}>
                  {shortName}
                </div>
                <div className="text-[10px] opacity-75">
                  {file.layer} {file.feature ? `· ${file.feature}` : ""}
                </div>
              </div>
            )
          },
          style: {
            background: "var(--bg-surface-elevated)",
            color: "var(--text-primary)",
            border: "1px solid var(--border-strong)",
            borderRadius: "6px",
            padding: "6px 10px",
            width: 215
          }
        });
      });
    });

    const builtEdges: Edge[] = inventory.graph.edges.map((edge, idx) => {
      const key = edgeKey(edge);
      const isCycle = cycleEdges.has(key);
      const isForbidden = forbiddenEdges.has(key);
      const color = isCycle ? "#ef4444" : isForbidden ? "#f59e0b" : "#64748b";
      return {
        id: `e-${idx}-${edge.from}-${edge.to}`,
        source: edge.from,
        target: edge.to,
        animated: isCycle,
        label: isCycle ? "cycle" : isForbidden ? "forbidden" : undefined,
        labelStyle: { fill: color, fontSize: 10, fontWeight: 600 },
        markerEnd: { type: MarkerType.ArrowClosed, color },
        style: {
          stroke: color,
          strokeWidth: isCycle || isForbidden ? 2.2 : 1.2,
          strokeDasharray: isForbidden && !isCycle ? "5 3" : undefined
        }
      };
    });

    return { nodes: builtNodes, edges: builtEdges };
  }, [cycleEdges, forbiddenEdges, graphMode, inventory]);

  const distinctRules = useMemo(() => {
    if (!findings) return [];
    return [...new Set(findings.findings.map((f) => f.ruleId))].sort(compareLabels);
  }, [findings]);

  const filteredFindings = useMemo(() => {
    if (!findings) return [];
    const q = search.trim().toLowerCase();
    return findings.findings.filter((f) => {
      if (categoryFilter !== "all" && f.category !== categoryFilter) return false;
      if (severityFilter !== "all" && f.severity !== severityFilter) return false;
      if (ruleFilter !== "all" && f.ruleId !== ruleFilter) return false;
      if (
        q &&
        !f.path.toLowerCase().includes(q) &&
        !f.ruleId.toLowerCase().includes(q) &&
        !f.evidence.detail.toLowerCase().includes(q) &&
        !f.impact.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [categoryFilter, findings, ruleFilter, search, severityFilter]);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Interactive Dependency Graph</CardTitle>
              <CardDescription>
                Inspect file imports grouped by architectural layer or feature. Cycles and forbidden imports are highlighted.
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ProvenanceBadge provenance={inventory ? provenance : "unavailable"} />
              <div
                role="group"
                aria-label="Graph grouping mode"
                className="inline-flex rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] p-0.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => setGraphMode("layer")}
                  aria-pressed={graphMode === "layer"}
                  className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                    graphMode === "layer"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  Layer View
                </button>
                <button
                  type="button"
                  onClick={() => setGraphMode("feature")}
                  aria-pressed={graphMode === "feature"}
                  className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                    graphMode === "feature"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  Feature View
                </button>
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-500" />
              Circular Dependency (AP003/AP004)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
              Forbidden Import (Layer/Feature Policy)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-slate-500" />
              Allowed Directive
            </span>
          </div>

          {inventory ? (
            <div className="h-[420px] w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              <ReactFlow nodes={nodes} edges={edges} fitView proOptions={{ hideAttribution: true }}>
                <Background gap={16} size={1} color="var(--border-subtle)" />
                <Controls />
                <MiniMap
                  nodeColor={() => "var(--border-strong)"}
                  maskColor="rgba(0, 0, 0, 0.25)"
                  style={{ backgroundColor: "var(--bg-surface)" }}
                />
              </ReactFlow>
            </div>
          ) : (
            <div className="flex h-64 items-center justify-center rounded-md border border-dashed border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
              No dependency graph loaded. Run a scan or switch to Preview Fixture mode.
            </div>
          )}
        </CardContent>
      </Card>

      {/* Findings Search & Filter */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Architecture Findings &amp; Advisories</CardTitle>
              <CardDescription>
                Confirmed rule violations are deterministic policy breaches; advisories are heuristic hypotheses requiring review.
              </CardDescription>
            </div>
            <Badge variant="outline">
              {filteredFindings.length} {filteredFindings.length === 1 ? "finding" : "findings"} shown
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
              <Input
                aria-label="Search findings"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search file, rule, or detail..."
                className="pl-8"
              />
            </div>

            <Select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as "all" | Category)}
            >
              <option value="all">All Categories (Confirmed &amp; Advisory)</option>
              <option value="confirmed">Confirmed Rule Findings Only</option>
              <option value="advisory">Advisory Findings Only</option>
            </Select>

            <Select
              aria-label="Filter by severity"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as "all" | Severity)}
            >
              <option value="all">All Severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
              <option value="info">Info</option>
            </Select>

            <Select aria-label="Filter by rule" value={ruleFilter} onChange={(e) => setRuleFilter(e.target.value)}>
              <option value="all">All Rules</option>
              {distinctRules.map((rule) => (
                <option key={rule} value={rule}>
                  {rule}
                </option>
              ))}
            </Select>
          </div>

          {filteredFindings.length === 0 ? (
            <div className="rounded-md border border-dashed border-[var(--border-subtle)] py-10 text-center text-xs text-[var(--text-muted)]">
              No matching findings for the current filters.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredFindings.map((finding) => (
                <div
                  key={finding.fingerprint}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/40 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono">
                        {finding.ruleId}
                      </Badge>
                      <Badge variant={finding.category === "confirmed" ? "danger" : "warning"}>
                        {finding.category === "confirmed" ? (
                          <ShieldAlert className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {finding.category === "confirmed" ? "Confirmed Violation" : "Advisory Hypothesis"}
                      </Badge>
                      <Badge variant={severityVariant(finding.severity)}>{finding.severity}</Badge>
                      <span className="font-mono text-xs text-[var(--text-primary)]">
                        {finding.path}:{finding.range.startLine}
                        {finding.range.endLine !== finding.range.startLine ? `-${finding.range.endLine}` : ""}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">
                      Confidence: {Math.round(finding.confidence * 100)}%
                    </span>
                  </div>

                  <div className="text-xs space-y-1.5">
                    <div>
                      <span className="font-semibold text-[var(--text-primary)]">Evidence:</span>{" "}
                      <span className="text-[var(--text-secondary)]">{finding.evidence.detail}</span>
                      {finding.evidence.peerPath && (
                        <span className="ml-1.5 font-mono text-[var(--text-muted)]">
                          (peer: {finding.evidence.peerPath})
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="font-semibold text-[var(--text-primary)]">Impact:</span>{" "}
                      <span className="text-[var(--text-secondary)]">{finding.impact}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-[var(--text-primary)]">Recommendation:</span>{" "}
                      <span className="text-[var(--text-secondary)]">{finding.recommendation}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
