import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { archpilotApi, ArchPilotApiError, COMMIT_SHA_PATTERN } from "../api/client";
import {
  pendingShiftStatus,
  previewFindings,
  previewHandoffs,
  previewHealth,
  previewIntegrations,
  previewInventory,
  previewMorningReport,
  previewProposals,
  previewWorkflowStatus
} from "../data/previewFixtures";
import { isTerminalWorkflow } from "../workflowPresentation";
import type {
  DataProvenance,
  FindingsResponse,
  HandoffsResponse,
  HealthScoreResponse,
  IntegrationsResponse,
  InventoryResponse,
  MorningReportResponse,
  ProposalsResponse,
  ShiftStatusView, ShiftReport, WorkflowHistory, Repositories,
  WorkflowStatusResponse
} from "../types/archpilot";

export type DataSourceMode = "live" | "preview";
export type ThemeMode = "dark" | "light";

export interface ConsoleState {
  theme: ThemeMode;
  toggleTheme: () => void;
  dataMode: DataSourceMode;
  setDataMode: (mode: DataSourceMode) => void;

  backendReachable: boolean | null;
  backendReady: boolean | null;
  integrations: IntegrationsResponse | null;
  integrationsError: string | null;

  activeScanId: string | null;
  recentScanIds: string[];
  setActiveScanId: (id: string | null) => void;
  inventory: InventoryResponse | null;
  findings: FindingsResponse | null;
  scanHealth: HealthScoreResponse | null;
  scanLoading: boolean;
  scanError: string | null;

  activeJobId: string | null;
  recentJobIds: string[];
  setActiveJobId: (id: string | null) => void;
  workflowStatus: WorkflowStatusResponse | null;
  handoffs: HandoffsResponse | null;
  proposals: ProposalsResponse | null;
  morningReport: MorningReportResponse | null;
  workflowLoading: boolean;
  workflowError: string | null;
  workflowDispatching: boolean;

  shiftStatus: ShiftStatusView;
  shiftReport: ShiftReport;
  shiftJobReports: ReadonlyMap<string, MorningReportResponse | null>;
  workflowHistory: WorkflowHistory | null;
  repositories: Repositories;
  jobProvenance: DataProvenance;
  provenance: DataProvenance;

  refreshAll: () => Promise<void>;
  runScan: (repository: string, revision: string) => Promise<void>;
  runWorkflow: (params: {
    repository: string;
    commit: string;
    approveModelEvidence: boolean;
    approveSyntheticRefactoring?: boolean;
  }) => Promise<void>;
}

const ConsoleContext = createContext<ConsoleState | null>(null);

const STORAGE_KEYS = {
  theme: "archpilot.theme",
  dataMode: "archpilot.dataMode",
  scanId: "archpilot.activeScanId",
  recentScans: "archpilot.recentScanIds",
  jobId: "archpilot.activeJobId",
  recentJobs: "archpilot.recentJobIds"
} as const;

type SnapshotBinding = { repository: string; commit: string };
type SelectionRequest = { id: string | null; version: number; dispatching: boolean; binding?: SnapshotBinding };
type ScanEvidence = { inventory: InventoryResponse; findings: FindingsResponse; scanHealth: HealthScoreResponse };
type WorkflowEvidence = Pick<ConsoleState, "handoffs" | "proposals" | "morningReport"> & { workflowStatus: WorkflowStatusResponse };

async function readBoundReport(jobId: string, repository: string, commit: string) {
  const report = await archpilotApi.getWorkflowReport(jobId);
  if (report.jobId !== jobId || report.repository !== repository || report.commit !== commit) {
    throw new Error("Workflow report does not match the selected job, repository, and commit.");
  }
  return report;
}

function storeSelection(idKey: string, listKey: string, id: string | null, recent: string[]) {
  try {
    if (id) localStorage.setItem(idKey, id);
    else localStorage.removeItem(idKey);
    localStorage.setItem(listKey, JSON.stringify(recent));
  } catch {
    // Selection remains usable when storage is blocked.
  }
}

function readStoredList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string").slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function ConsoleProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.theme) === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });

  const [dataMode, setDataModeState] = useState<DataSourceMode>(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.dataMode) === "preview" ? "preview" : "live";
    } catch {
      return "live";
    }
  });

  const [backendReachable, setBackendReachable] = useState<boolean | null>(null);
  const [backendReady, setBackendReady] = useState<boolean | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationsResponse | null>(null);
  const [integrationsError, setIntegrationsError] = useState<string | null>(null);

  const [activeScanId, setActiveScanIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.scanId);
    } catch {
      return null;
    }
  });
  const [recentScanIds, setRecentScanIds] = useState<string[]>(() => readStoredList(STORAGE_KEYS.recentScans));
  const [scanEvidence, setScanEvidence] = useState<ScanEvidence | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [activeJobId, setActiveJobIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.jobId);
    } catch {
      return null;
    }
  });
  const [recentJobIds, setRecentJobIds] = useState<string[]>(() => readStoredList(STORAGE_KEYS.recentJobs));
  const [workflowEvidence, setWorkflowEvidence] = useState<WorkflowEvidence | null>(null);
  const [repositories, setRepositories] = useState<Repositories>([]);
  const [workflowHistory, setWorkflowHistory] = useState<WorkflowHistory | null>(null);
  const [shiftStatus, setShiftStatus] = useState<ShiftStatusView | null>(null);
  const [shiftReport, setShiftReport] = useState<ShiftReport>(null);
  const [shiftJobReports, setShiftJobReports] = useState<ReadonlyMap<string, MorningReportResponse | null>>(() => new Map());
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [workflowDispatching, setWorkflowDispatching] = useState(false);

  // Invalidate work synchronously on selection/mode changes, even before React commits the next render.
  const requests = useRef<{ mode: DataSourceMode; overviewVersion: number; scan: SelectionRequest; job: SelectionRequest }>({
    mode: dataMode,
    overviewVersion: 0,
    scan: { id: activeScanId, version: 0, dispatching: false },
    job: { id: activeJobId, version: 0, dispatching: false }
  });
  const invalidateRequests = useCallback(() => {
    const current = requests.current;
    current.overviewVersion++;
    current.scan.version++;
    current.job.version++;
    current.scan.dispatching = false;
    current.job.dispatching = false;
  }, []);

  useEffect(() => {
    storeSelection(STORAGE_KEYS.scanId, STORAGE_KEYS.recentScans, activeScanId, recentScanIds);
  }, [activeScanId, recentScanIds]);
  useEffect(() => {
    storeSelection(STORAGE_KEYS.jobId, STORAGE_KEYS.recentJobs, activeJobId, recentJobIds);
  }, [activeJobId, recentJobIds]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem(STORAGE_KEYS.theme, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const loadScanDetails = useCallback(async () => {
    const { scan, mode } = requests.current;
    const scanId = scan.id;
    if (mode !== "live" || !scanId || scan.dispatching) return;
    const version = ++scan.version;
    setScanLoading(true);
    setScanError(null);
    try {
      const [inventory, findings, scanHealth] = await Promise.all([
        archpilotApi.getInventory(scanId),
        archpilotApi.getFindings(scanId),
        archpilotApi.getScanHealth(scanId)
      ]);
      if (version !== scan.version) return;
      if ([inventory, findings, scanHealth].some(item => item.scanId !== scanId) ||
          findings.commit !== inventory.repository.commit || scanHealth.commit !== inventory.repository.commit ||
          (scan.binding && (inventory.repository.alias !== scan.binding.repository || inventory.repository.commit !== scan.binding.commit))) {
        throw new Error("Scan evidence does not match the selected scan.");
      }
      setScanEvidence({ inventory, findings, scanHealth });
    } catch (err) {
      if (version !== scan.version) return;
      setScanEvidence(null);
      setScanError(err instanceof Error ? err.message : "Failed to load scan details.");
    } finally {
      if (version === scan.version) setScanLoading(false);
    }
  }, []);

  const loadWorkflowDetails = useCallback(async () => {
    const { job, mode } = requests.current;
    const jobId = job.id;
    if (mode !== "live" || !jobId || job.dispatching) return;
    const version = ++job.version;
    setWorkflowLoading(true);
    setWorkflowError(null);
    try {
      const workflowStatus = await archpilotApi.getWorkflowStatus(jobId);
      if (version !== job.version) return;
      if (workflowStatus.jobId !== jobId || (job.binding &&
          (workflowStatus.repository !== job.binding.repository || workflowStatus.commit !== job.binding.commit))) {
        throw new Error("Workflow status does not match the selected job.");
      }
      setWorkflowEvidence({ workflowStatus, handoffs: null, proposals: null, morningReport: null });
      function matching<T extends { jobId: string; commit: string }>(item: T | null) {
        return item?.jobId === jobId && item.commit === workflowStatus.commit ? item : null;
      }
      const loadHandoffsAndProposals = Promise.all([
        archpilotApi.getWorkflowHandoffs(jobId).catch(() => null),
        archpilotApi.getWorkflowProposals(jobId).catch(() => null)
      ]).then(([handoffs, proposals]) => {
        if (version !== job.version) return;
        setWorkflowEvidence(prev => prev && { ...prev, handoffs: matching(handoffs), proposals: matching(proposals) });
      });
      const loadReport = isTerminalWorkflow(workflowStatus.status)
        ? readBoundReport(jobId, workflowStatus.repository, workflowStatus.commit).then(report => {
          if (version !== job.version) return;
          setWorkflowEvidence(prev => prev && { ...prev, morningReport: report });
        }).catch((err: unknown) => {
          if (version !== job.version) return;
          setWorkflowError(`Could not load the saved report: ${err instanceof Error ? err.message : "Unknown error."}`);
        }) : null;
      await Promise.all([loadHandoffsAndProposals, loadReport]);
    } catch (err) {
      if (version !== job.version) return;
      setWorkflowEvidence(null);
      setWorkflowError(`Could not load the saved workflow status: ${err instanceof Error ? err.message : "Unknown error."}`);
    } finally {
      if (version === job.version) setWorkflowLoading(false);
    }
  }, []);

  const selectScan = useCallback(async (id: string | null, binding?: SnapshotBinding) => {
    const { scan, mode } = requests.current;
    if (mode !== "live") return;
    if (scan.id !== id || binding) {
      setScanEvidence(null);
      scan.binding = binding;
    }
    scan.id = id;
    scan.version++;
    scan.dispatching = false;
    setActiveScanIdState(id);
    setScanError(null);
    if (id) {
      setRecentScanIds(prev => [id, ...prev.filter(item => item !== id)].slice(0, 8));
      await loadScanDetails();
    } else {
      setScanLoading(false);
    }
  }, [loadScanDetails]);

  const selectJob = useCallback(async (id: string | null, binding?: SnapshotBinding) => {
    const { job, mode } = requests.current;
    if (mode !== "live") return;
    setWorkflowEvidence(null);
    if (job.id !== id || binding) job.binding = binding;
    job.id = id;
    job.version++;
    job.dispatching = false;
    setActiveJobIdState(id);
    setWorkflowDispatching(false);
    setWorkflowError(null);
    if (id) {
      setRecentJobIds(prev => [id, ...prev.filter(item => item !== id)].slice(0, 8));
      await loadWorkflowDetails();
    } else {
      setWorkflowLoading(false);
    }
  }, [loadWorkflowDetails]);

  const setActiveScanId = useCallback((id: string | null) => { void selectScan(id); }, [selectScan]);
  const setActiveJobId = useCallback((id: string | null) => { void selectJob(id); }, [selectJob]);

  const loadOverview = useCallback(async () => {
    const current = requests.current;
    if (current.mode !== "live") return;
    const version = ++current.overviewVersion;
    const isCurrent = () => version === current.overviewVersion;
    try {
      await archpilotApi.getHealth();
      if (!isCurrent()) return;
      setBackendReachable(true);
      const ready = await archpilotApi.getReady().then(() => true, () => false);
      if (!isCurrent()) return;
      setBackendReady(ready);
      const intg = await archpilotApi.getIntegrations();
      if (!isCurrent()) return;
      setIntegrations(intg);
      setIntegrationsError(null);
    } catch (err) {
      if (!isCurrent()) return;
      setBackendReachable(false);
      setBackendReady(false);
      setIntegrations(null);
      setIntegrationsError(
        err instanceof ArchPilotApiError
          ? `${err.code}: ${err.message}`
          : "Local Fastify backend unreachable on /api (127.0.0.1:3000)."
      );
    }

    const [repositoriesResult, history, shift, report] = await Promise.all([
      archpilotApi.getRepositories().catch(() => null), archpilotApi.getWorkflowHistory().catch(() => null),
      archpilotApi.getShift().catch(() => null), archpilotApi.getShiftReport().catch(() => null)
    ]);
    if (!isCurrent()) return;
    setRepositories(repositoriesResult?.repositories ?? []);
    setWorkflowHistory(history?.workflows ?? null);
    const saved = shift?.shift;
    const savedReport = report?.report?.startedAt === saved?.startedAt ? report?.report ?? null : null;
    setShiftReport(savedReport);
    setShiftJobReports(new Map());
    setShiftStatus(saved ? { ...saved, key: saved.startedAt, provenance: "live_repository",
      plannedDurationHours: (Date.parse(saved.plannedEndAt) - Date.parse(saved.startedAt)) / 3_600_000,
      modelRequestsUsed: savedReport?.modelRequestsUsed, modelRequestCeiling: savedReport?.modelRequestCeiling } : {
      ...pendingShiftStatus, state: shift ? "pending" : "unavailable", provenance: "unavailable", plannedDurationHours: 0,
      note: shift ? "No shift is recorded in this backend." : "Persisted shift status could not be loaded."
    });
    await Promise.all((savedReport?.snapshots ?? []).map(async ({ jobId, alias, commit, status }) => {
      if (!jobId || !isTerminalWorkflow(status)) return;
      const jobReport = await readBoundReport(jobId, alias, commit).catch(() => null);
      if (isCurrent()) setShiftJobReports(previous => new Map(previous).set(jobId, jobReport));
    }));
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadOverview(), loadScanDetails(), loadWorkflowDetails()]);
  }, [loadOverview, loadScanDetails, loadWorkflowDetails]);

  useEffect(() => {
    void refreshAll();
    return invalidateRequests;
  }, [refreshAll, invalidateRequests]);

  const setDataMode = useCallback((mode: DataSourceMode) => {
    if (mode === requests.current.mode) return;
    requests.current.mode = mode;
    invalidateRequests();
    setDataModeState(mode);
    setBackendReachable(null);
    setBackendReady(null);
    setIntegrations(null);
    setIntegrationsError(null);
    setRepositories([]);
    setWorkflowHistory(null);
    setShiftStatus(null);
    setShiftReport(null);
    setShiftJobReports(new Map());
    setScanEvidence(null);
    setScanLoading(false);
    setScanError(null);
    setWorkflowEvidence(null);
    setWorkflowLoading(false);
    setWorkflowDispatching(false);
    setWorkflowError(null);
    try {
      localStorage.setItem(STORAGE_KEYS.dataMode, mode);
    } catch {
      // ignore
    }
    if (mode === "live") void refreshAll();
  }, [invalidateRequests, refreshAll]);

  const runScan = useCallback(
    async (repository: string, revision: string) => {
      const { mode, scan } = requests.current;
      if (mode !== "live") throw new Error("Switch to Live Backend mode to run a real repository scan.");
      const version = ++scan.version;
      scan.dispatching = true;
      setScanLoading(true);
      setScanError(null);
      try {
        const created = await archpilotApi.startScan(repository, revision);
        if (version !== scan.version) return;
        const { alias, commit } = created.repository;
        const submittedRevision = revision.trim();
        if (alias !== repository.trim() || !COMMIT_SHA_PATTERN.test(commit) ||
            (COMMIT_SHA_PATTERN.test(submittedRevision) && submittedRevision !== commit)) {
          throw new Error("Scan receipt does not match the submitted repository and revision.");
        }
        await selectScan(created.scanId, { repository: alias, commit });
      } catch (err) {
        if (version !== scan.version) return;
        scan.dispatching = false;
        setScanError(err instanceof Error ? err.message : "Scan failed.");
        setScanLoading(false);
        throw err;
      }
    },
    [selectScan]
  );

  const runWorkflow = useCallback(
    async (params: {
      repository: string;
      commit: string;
      approveModelEvidence: boolean;
      approveSyntheticRefactoring?: boolean;
    }) => {
      const { mode, job } = requests.current;
      if (mode !== "live") throw new Error("Switch to Live Backend mode to dispatch an Omega workflow.");
      if (job.dispatching) throw new Error("A workflow dispatch is already in progress.");
      const version = ++job.version;
      job.dispatching = true;
      setWorkflowDispatching(true);
      setWorkflowLoading(false);
      try {
        const receipt = await archpilotApi.startWorkflow(params);
        if (version !== job.version) return;
        const { repository, commit } = receipt;
        if (repository !== params.repository.trim() || commit !== params.commit.trim()) {
          throw new Error("Workflow receipt does not match the submitted repository and commit.");
        }
        await selectJob(receipt.jobId, { repository, commit });
      } catch (err) {
        if (version !== job.version) return;
        job.dispatching = false;
        setWorkflowDispatching(false);
        throw err;
      }
    },
    [selectJob]
  );

  const preview = dataMode === "preview";
  const provenance: DataProvenance = preview ? "preview_fixture" : scanEvidence ? "live_repository" : "unavailable";

  return (
    <ConsoleContext.Provider
      value={{
        theme,
        toggleTheme,
        dataMode,
        setDataMode,
        backendReachable: preview ? null : backendReachable,
        backendReady: preview ? null : backendReady,
        integrations: preview ? previewIntegrations : integrations,
        integrationsError: preview ? null : integrationsError,
        activeScanId: preview ? null : activeScanId,
        recentScanIds: preview ? [] : recentScanIds,
        setActiveScanId,
        inventory: preview ? previewInventory : scanEvidence?.inventory ?? null,
        findings: preview ? previewFindings : scanEvidence?.findings ?? null,
        scanHealth: preview ? previewHealth : scanEvidence?.scanHealth ?? null,
        scanLoading: !preview && scanLoading,
        scanError: preview ? null : scanError,
        activeJobId: preview ? null : activeJobId,
        recentJobIds: preview ? [] : recentJobIds,
        setActiveJobId,
        workflowStatus: preview ? previewWorkflowStatus : workflowEvidence?.workflowStatus ?? null,
        handoffs: preview ? previewHandoffs : workflowEvidence?.handoffs ?? null,
        proposals: preview ? previewProposals : workflowEvidence?.proposals ?? null,
        morningReport: preview ? previewMorningReport : workflowEvidence?.morningReport ?? null,
        workflowLoading: !preview && workflowLoading,
        workflowError: preview ? null : workflowError,
        workflowDispatching: !preview && workflowDispatching,
        shiftStatus: preview ? { ...pendingShiftStatus, provenance: "preview_fixture" } : shiftStatus ?? {
          ...pendingShiftStatus, state: "unavailable", plannedDurationHours: 0, note: "Waiting for persisted shift status."
        },
        shiftReport: preview ? null : shiftReport,
        shiftJobReports,
        workflowHistory: preview ? null : workflowHistory,
        repositories: preview ? [] : repositories,
        jobProvenance: preview ? "preview_fixture" :
          workflowEvidence?.workflowStatus.provenance ??
          workflowHistory?.find(job => job.jobId === activeJobId)?.provenance ?? "unavailable",
        provenance,
        refreshAll,
        runScan,
        runWorkflow
      }}
    >
      {children}
    </ConsoleContext.Provider>
  );
}

export function useConsole(): ConsoleState {
  const ctx = useContext(ConsoleContext);
  if (!ctx) throw new Error("useConsole must be used inside ConsoleProvider.");
  return ctx;
}
