import React, { useState } from "react";
import {
  Activity,
  FileText,
  FolderSearch,
  GitFork,
  LayoutDashboard,
  Menu,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Timer,
  Wrench,
  X
} from "lucide-react";
import { useConsole } from "../context/ConsoleContext";
import { cn } from "../lib/utils";
import { ProvenanceBadge } from "./ProvenanceBadge";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export type PageId =
  | "overview"
  | "scanner"
  | "explorer"
  | "activity"
  | "refactoring"
  | "night-shift"
  | "morning-report";

const NAV_ITEMS: { id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "scanner", label: "Repository Scanner", icon: FolderSearch },
  { id: "explorer", label: "Architecture Explorer", icon: GitFork },
  { id: "activity", label: "Agent Activity", icon: Activity },
  { id: "refactoring", label: "Refactoring Review", icon: Wrench },
  { id: "night-shift", label: "Night Shift", icon: Timer },
  { id: "morning-report", label: "Morning Report", icon: FileText }
];

export function Layout({
  activePage,
  onNavigate,
  children
}: {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  children: React.ReactNode;
}) {
  const { theme, toggleTheme, dataMode, setDataMode, backendReachable, provenance, refreshAll } = useConsole();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  };

  const navContent = (
    <nav aria-label="Primary navigation" className="flex flex-col gap-1 px-3 py-4">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = activePage === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              onNavigate(item.id);
              setMobileNavOpen(false);
            }}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium transition-colors cursor-pointer",
              active
                ? "bg-[var(--accent-primary)]/12 text-[var(--accent-primary)] border border-[var(--accent-primary)]/30"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] border border-transparent"
            )}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-muted)]">
            <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight">ArchPilot</div>
            <div className="text-[11px] text-[var(--text-muted)]">Developer Console</div>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">{navContent}</div>
        <div className="border-t border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)] space-y-1.5">
          <div className="flex items-center justify-between">
            <span>Boundary</span>
            <span className="font-mono text-[11px] text-[var(--text-secondary)]">127.0.0.1</span>
          </div>
          <div className="flex items-center justify-between">
            <span>Repo Writes</span>
            <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400">Blocked</span>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-64 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3.5">
              <span className="text-sm font-semibold">ArchPilot</span>
              <Button variant="ghost" size="icon" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation">
                <X className="h-4 w-4" />
              </Button>
            </div>
            {navContent}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 lg:px-6">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight">
                {NAV_ITEMS.find((i) => i.id === activePage)?.label}
              </h1>
              <ProvenanceBadge provenance={provenance} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {dataMode === "live" && (
              <Badge variant={backendReachable ? "success" : backendReachable === false ? "danger" : "secondary"}>
                {backendReachable ? "Backend Connected" : backendReachable === false ? "Backend Offline" : "Checking Backend"}
              </Badge>
            )}

            <div
              role="group"
              aria-label="Data source mode"
              className="inline-flex rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-muted)] p-0.5 text-xs"
            >
              <button
                type="button"
                onClick={() => setDataMode("live")}
                aria-pressed={dataMode === "live"}
                className={cn(
                  "rounded px-2.5 py-1 font-medium transition-colors cursor-pointer",
                  dataMode === "live"
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                Live Backend
              </button>
              <button
                type="button"
                onClick={() => setDataMode("preview")}
                aria-pressed={dataMode === "preview"}
                className={cn(
                  "rounded px-2.5 py-1 font-medium transition-colors cursor-pointer",
                  dataMode === "preview"
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                )}
              >
                Preview Fixture
              </button>
            </div>

            <Button variant="outline" size="sm" onClick={handleRefresh} disabled={refreshing} aria-label="Refresh data">
              <RefreshCw className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
              <span className="hidden sm:inline">Refresh</span>
            </Button>

            <Button
              variant="outline"
              size="icon"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        {dataMode === "preview" && (
          <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-800 dark:text-amber-300 lg:px-6">
            <strong>Preview Fixture Mode:</strong> Displaying sanitized reference evidence (ShopLite baseline &amp; synthetic refactoring).
            Switch to <strong>Live Backend</strong> to query your local Fastify server.
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-7xl w-full mx-auto space-y-6">{children}</main>
      </div>
    </div>
  );
}
