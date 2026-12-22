import { Badge } from "./ui/badge";
import type { DataProvenance } from "../types/archpilot";

const labels: Record<DataProvenance, { text: string; variant: "success" | "info" | "warning" | "secondary" | "danger" }> = {
  live_repository: { text: "Live Repository", variant: "success" },
  synthetic_fixture: { text: "Synthetic Fixture", variant: "info" },
  preview_fixture: { text: "Preview Fixture", variant: "warning" },
  unavailable: { text: "Unavailable", variant: "secondary" },
  not_run: { text: "Not Run", variant: "secondary" }
};

export function ProvenanceBadge({ provenance, className }: { provenance: DataProvenance; className?: string }) {
  const cfg = labels[provenance];
  return (
    <Badge variant={cfg.variant} className={className} data-provenance={provenance}>
      {cfg.text}
    </Badge>
  );
}
