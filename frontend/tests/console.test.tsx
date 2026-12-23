import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { archpilotApi } from "../src/api/client";
import { ConsoleProvider, useConsole } from "../src/context/ConsoleContext";
import {
  previewFindings, previewHandoffs, previewHealth, previewIntegrations, previewInventory,
  previewMorningReport, previewProposals, previewWorkflowStatus
} from "../src/data/previewFixtures";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function mockScan(id: string) {
  return {
    inventory: { ...previewInventory, scanId: id, repository: { ...previewInventory.repository, alias: id } },
    findings: { ...previewFindings, scanId: id },
    health: { ...previewHealth, scanId: id }
  };
}

describe("ArchPilot Developer Console", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"))
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders honest offline/unavailable state in Live Backend mode without inventing scores", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("Backend Offline")).toBeInTheDocument();
    });
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
    expect(screen.getByText("Local Backend Unreachable")).toBeInTheDocument();
  });

  it("switches to Preview Fixture mode, navigates all 7 pages, and preserves verification boundaries", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Preview Fixture" }));
    expect(await screen.findByText(/13 \/ 100/)).toBeInTheDocument();
    expect(screen.getByText("34 confirmed")).toBeInTheDocument();
    expect(screen.getByText("23")).toBeInTheDocument();

    // Scanner documents the supported revision inputs without suggesting symbolic HEAD.
    await user.click(screen.getByRole("button", { name: /Repository Scanner/i }));
    expect(screen.getByText("Pinned Snapshot & Inventory Receipt")).toBeInTheDocument();
    expect(screen.getByLabelText("Authorized Revision (Branch / 40-char SHA)")).toHaveValue("main");
    expect(screen.queryByRole("button", { name: "HEAD" })).not.toBeInTheDocument();

    // Architecture Explorer filters confirmed vs advisory
    await user.click(screen.getByRole("button", { name: /Architecture Explorer/i }));
    expect(screen.getByRole("heading", { name: "Interactive Dependency Graph", level: 2 })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Feature View" }));
    expect(screen.getAllByText(/^(?:core|presentation) · (?:auth|cart|catalog|checkout|core)$/).map(item => item.textContent))
      .toEqual(["presentation · auth", "presentation · cart", "presentation · catalog", "presentation · checkout", "core · core", "core · core", "core · core"]);
    const ruleSelect = screen.getByRole("combobox", { name: "Filter by rule" });
    expect(within(ruleSelect).getAllByRole("option").map(option => option.textContent))
      .toEqual(["All Rules", "AP002", "AP003", "AP004", "AP011", "AP102", "AP104"]);
    const categorySelect = screen.getByLabelText("Filter by category");
    await user.selectOptions(categorySelect, "advisory");
    expect(screen.getByText("2 findings shown")).toBeInTheDocument();

    // Agent Activity shows all 7 Omega stages
    await user.click(screen.getByRole("button", { name: /Agent Activity/i }));
    expect(screen.getByText("Omega Workflow Pipeline")).toBeInTheDocument();
    expect(screen.getByText("Architecture Auditor")).toBeInTheDocument();
    expect(screen.getByText("Verification Guardian")).toBeInTheDocument();

    // Refactoring Review never claims behavioural verification passed
    await user.click(screen.getByRole("button", { name: /Refactoring Review/i }));
    expect(screen.getByText("Human Review Required · Automatic Merging Disabled")).toBeInTheDocument();
    expect(screen.getByText("Pending Separate Checks")).toBeInTheDocument();
    expect(screen.getByText("not_independently_analyzed")).toBeInTheDocument();

    // Night Shift shows honest pending read-only status
    await user.click(screen.getByRole("button", { name: /Night Shift/i }));
    expect(screen.getByText(/Read-Only Shift Monitor/i)).toBeInTheDocument();
    expect(screen.getByText("pending")).toBeInTheDocument();

    // Morning Report renders handover & export
    await user.click(screen.getByRole("button", { name: /Morning Report/i }));
    expect(screen.getByRole("heading", { name: "ArchPilot Architecture Morning Report", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Remaining Developer Decisions & Outstanding Gates", level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Export Sanitized JSON/i })).toBeInTheDocument();
  });

  it("renders stored workflow history and shift reports without preview or synthetic provenance leaks", async () => {
    const user = userEvent.setup();
    const jobId = "a".repeat(64);
    const commit = "b".repeat(40);
    const startedAt = "2026-01-01T00:00:00.000Z";
    const shift = { state: "finished", startedAt, plannedEndAt: "2026-01-01T06:00:00.000Z", elapsedMs: 21_600_000,
      mode: "read_only_analysis", tirion: "not_dispatched", snapshots: [{ alias: "shoplite", commit, jobId, status: "succeeded" }], events: [] };
    const failedAttempt = { at: startedAt, node: "auditor", code: "PROVIDER_NETWORK" };
    const responses: Record<string, unknown> = {
      "/api/health": { status: "ok" }, "/api/ready": { status: "ready" },
      "/api/repositories": { repositories: [{ alias: "shoplite", kind: "github" }] },
      "/api/architecture-workflows": { workflows: [{ jobId, commit, repository: "shoplite", createdAt: startedAt,
        updatedAt: startedAt, status: "succeeded", provenance: "synthetic_fixture" }] },
      [`/api/architecture-workflows/${jobId}`]: { ...previewWorkflowStatus, jobId, commit, provenance: "synthetic_fixture", activity: [
        { ...failedAttempt, event: "provider.settled" },
        { ...failedAttempt, event: "workflow.step.retrying" },
        ...previewWorkflowStatus.activity
      ] },
      [`/api/architecture-workflows/${jobId}/proposals`]: { ...previewProposals, jobId, commit },
      "/api/shifts/latest": { shift },
      "/api/shifts/latest/report": { report: { ...shift, distinctFindings: 7, distinctReviewReadyPlans: 1, modelRequestsUsed: 2, modelRequestCeiling: 8 } }
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Object.hasOwn(responses, url) ? Response.json(responses[url]) : new Response(null, { status: 404 })));
    render(<App />);
    await user.click(screen.getByRole("button", { name: /Agent Activity/i }));
    await user.click(await screen.findByRole("button", { name: "shoplite @ bbbbbbbbbb" }));
    const pipelineHeader = screen.getByRole("heading", { name: "Omega Workflow Pipeline" }).parentElement!.parentElement!;
    expect(await within(pipelineHeader).findByText("succeeded")).toBeInTheDocument();
    expect(within(pipelineHeader).getByText("Synthetic Fixture")).toBeInTheDocument();
    expect(within(screen.getByText("Architecture Auditor").parentElement!).getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("Checkpoint Recovery Events (1)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Refactoring Review/i }));
    expect(await screen.findByText(/Receipt: 0000000000000001/)).toBeInTheDocument();
    expect(screen.getByText("20 / 100")).toBeInTheDocument();
    expect(screen.getByText("100 / 100")).toBeInTheDocument();
    expect(screen.getByText("Pending Separate Checks")).toBeInTheDocument();
    expect(screen.getByText("not_independently_analyzed")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Night Shift/i }));
    expect(await screen.findByText("finished")).toBeInTheDocument();
    expect(screen.getByText("2 / 8")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Morning Report/i }));
    expect(await screen.findByText("Persisted shift morning report")).toBeInTheDocument();
    expect(screen.getByText(/7 distinct findings/)).toBeInTheDocument();
  });

  it("loads both saved shift reports by history, ID, and selector without dispatching work", async () => {
    const user = userEvent.setup();
    const startedAt = "2026-01-01T00:00:00.000Z";
    const endedAt = "2026-01-01T06:00:00.000Z";
    const shop = { alias: "shop-fixture", commit: "a".repeat(40), jobId: "b".repeat(64), status: "succeeded" };
    const habit = { alias: "habit-fixture", commit: "c".repeat(40), jobId: "d".repeat(64), status: "incomplete" };
    const snapshots = [shop, habit];
    const shift = { state: "finished", startedAt, plannedEndAt: endedAt, endedAt, elapsedMs: 21_600_000,
      mode: "read_only_analysis", tirion: "not_dispatched", snapshots, events: [{ at: startedAt, kind: "shift.resumed" }] };
    const gaps = ["INVENTORY_WARNINGS", "UNCLASSIFIED_FILES", "PARTIAL_DECLARATIONS"];
    const responses: Record<string, unknown> = {
      "/api/health": { status: "ok" }, "/api/shifts/latest": { shift },
      "/api/shifts/latest/report": { report: { ...shift, distinctFindings: 3, distinctReviewReadyPlans: 1,
        modelRequestsUsed: 2, modelRequestCeiling: 8 } },
      "/api/architecture-workflows": { workflows: snapshots.map(({ alias, ...job }) => ({ ...job, repository: alias,
        createdAt: startedAt, updatedAt: endedAt, provenance: "live_repository" })) }
    };
    for (const { alias, ...job } of snapshots) {
      const path = `/api/architecture-workflows/${job.jobId}`;
      const binding = { ...job, repository: alias };
      responses[path] = { ...previewWorkflowStatus, ...binding, provenance: "live_repository" };
      responses[`${path}/report`] = { ...previewMorningReport, ...binding, title: `${alias} report`, generatedAt: endedAt,
        evidenceStatus: job.status === "incomplete" ? "incomplete" : "complete", evidenceGaps: job.status === "incomplete" ? gaps : [],
        confirmedViolations: [{ ruleId: "AP001", path: "lib/example.dart" }], advisories: [],
        prioritizedRecommendations: [], modelRequests: [] };
    }
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      Object.hasOwn(responses, url) && (!init?.method || init.method === "GET") ? Response.json(responses[url]) : new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Agent Activity" }));
    const historyButton = await screen.findByRole("button", { name: /^habit-fixture @/ });
    await user.click(historyButton);
    expect(historyButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(`Active Job: ${habit.jobId}`)).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "Workflow Job ID" });
    expect(input).toHaveValue(habit.jobId);
    await user.clear(input);
    await user.paste(shop.jobId);
    await user.click(screen.getByRole("button", { name: "Load" }));
    expect(screen.getByText(`Active Job: ${shop.jobId}`)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Morning Report" }));
    expect(await screen.findByRole("heading", { name: "shop-fixture report" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Evidence incomplete" })).not.toBeInTheDocument();
    const selector = screen.getByLabelText("Repository / saved workflow");
    expect(selector).toHaveValue(shop.jobId);
    await user.selectOptions(selector, habit.jobId);
    expect(await screen.findByRole("heading", { name: "habit-fixture report" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Evidence incomplete" })).toBeInTheDocument();
    for (const code of gaps) expect(screen.getByText(code)).toBeInTheDocument();
    expect(screen.getByText(/3 distinct findings · 1 review-ready plans · 2 \/ 8 model requests/)).toBeInTheDocument();
    expect((await screen.findAllByText(/1 findings \(1 confirmed/))).toHaveLength(2);
    await user.click(screen.getByText("Available findings for habit-fixture"));
    expect(within(screen.getByText("Available findings for habit-fixture").parentElement!).getByText("lib/example.dart")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Night Shift" }));
    expect(screen.getByText("finished")).toBeInTheDocument();
    const ended = screen.getByText("Ended At:").nextElementSibling;
    expect(ended).toHaveAttribute("datetime", endedAt);
    expect(ended).toHaveTextContent(/GMT(?:[+-][\d:]+)?$/);
    expect(ended).not.toHaveTextContent(endedAt);
    expect(fetchMock.mock.calls.every(([url, init]) => !url.includes("/repository-scans") && (!init?.method || init.method === "GET"))).toBe(true);
  });

  it("separates dispatch approval from saved report validation and retries the selected job", async () => {
    const user = userEvent.setup();
    const jobId = "a".repeat(64);
    const commit = "b".repeat(40);
    const binding = { jobId, commit, repository: "shop" };
    const report = { ...previewMorningReport, ...binding, title: "Recovered saved report" };
    const reportReplies = [{ ...report, evidenceGaps: null }, { ...report, repository: "different" }, report];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === `/api/architecture-workflows/${jobId}`) return Response.json({ ...previewWorkflowStatus, ...binding });
      if (url === `/api/architecture-workflows/${jobId}/report`) return Response.json(reportReplies.shift());
      return new Response(null, { status: 404 });
    }));
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Agent Activity" }));
    await user.type(screen.getByLabelText("Pinned 40-char Commit SHA"), commit);
    await user.click(screen.getByRole("button", { name: "Run Workflow" }));
    expect(await screen.findByText(/Explicit operator approval/)).toBeInTheDocument();
    await user.click(screen.getByRole("textbox", { name: "Workflow Job ID" }));
    await user.paste(jobId);
    await user.click(screen.getByRole("button", { name: "Load" }));
    expect(await screen.findByText(/Could not load the saved report: .*evidenceGaps/)).toBeInTheDocument();
    expect(screen.getByText(/Explicit operator approval/)).toBeInTheDocument();
    expect(screen.getByText(`Active Job: ${jobId}`)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Morning Report" }));
    expect(screen.queryByText(/Explicit operator approval/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry saved workflow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not match the selected job, repository, and commit");
    await user.click(screen.getByRole("button", { name: "Retry saved workflow" }));
    expect(await screen.findByRole("heading", { name: "Recovered saved report" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps fixtures and retained live selections isolated across a deferred live refresh", async () => {
    const scanId = "saved-live-scan";
    const jobId = "a".repeat(64);
    const scan = mockScan(scanId);
    const oldInventory = deferred<typeof scan.inventory>();
    const oldStatus = deferred<typeof previewWorkflowStatus>();
    const oldHealth = deferred<{ status: "ok" }>();
    const newInventory = deferred<typeof scan.inventory>();
    const newStatus = deferred<typeof previewWorkflowStatus>();
    localStorage.setItem("archpilot.activeScanId", scanId);
    localStorage.setItem("archpilot.recentScanIds", JSON.stringify([scanId]));
    localStorage.setItem("archpilot.activeJobId", jobId);
    localStorage.setItem("archpilot.recentJobIds", JSON.stringify([jobId]));
    const health = vi.spyOn(archpilotApi, "getHealth").mockReturnValueOnce(oldHealth.promise).mockResolvedValue({ status: "ok" });
    const ready = vi.spyOn(archpilotApi, "getReady").mockResolvedValue({ status: "ready" });
    vi.spyOn(archpilotApi, "getIntegrations").mockResolvedValue(previewIntegrations);
    vi.spyOn(archpilotApi, "getInventory").mockReturnValueOnce(oldInventory.promise).mockReturnValueOnce(newInventory.promise);
    vi.spyOn(archpilotApi, "getFindings").mockResolvedValue(scan.findings);
    vi.spyOn(archpilotApi, "getScanHealth").mockResolvedValue(scan.health);
    const status = vi.spyOn(archpilotApi, "getWorkflowStatus").mockReturnValueOnce(oldStatus.promise).mockReturnValueOnce(newStatus.promise);
    const handoffs = vi.spyOn(archpilotApi, "getWorkflowHandoffs");

    const { result } = renderHook(useConsole, { wrapper: ConsoleProvider });
    expect(result.current).toMatchObject({ dataMode: "live", activeScanId: scanId, activeJobId: jobId, scanLoading: true, workflowLoading: true });
    act(() => result.current.setDataMode("preview"));
    expect(result.current).toMatchObject({
      inventory: previewInventory, workflowStatus: previewWorkflowStatus, jobProvenance: "preview_fixture", provenance: "preview_fixture",
      activeScanId: null, activeJobId: null, recentScanIds: [], recentJobIds: [], backendReady: null, scanLoading: false, workflowLoading: false
    });
    await act(async () => {
      result.current.setActiveScanId("ignored-scan");
      result.current.setActiveJobId("ignored-job");
      oldInventory.resolve(scan.inventory);
      oldHealth.resolve({ status: "ok" });
      await result.current.refreshAll();
    });
    expect(result.current.inventory?.scanId).toBe(previewInventory.scanId);
    expect(result.current.backendReachable).toBeNull();
    expect(health).toHaveBeenCalledTimes(1);
    expect(ready).not.toHaveBeenCalled();
    expect(localStorage.getItem("archpilot.activeScanId")).toBe(scanId);
    expect(localStorage.getItem("archpilot.activeJobId")).toBe(jobId);

    act(() => result.current.setDataMode("live"));
    expect(result.current).toMatchObject({ activeScanId: scanId, activeJobId: jobId, recentScanIds: [scanId], recentJobIds: [jobId],
      inventory: null, findings: null, scanHealth: null, workflowStatus: null, handoffs: null, proposals: null, morningReport: null,
      provenance: "unavailable", jobProvenance: "unavailable", scanLoading: true, workflowLoading: true });
    await act(async () => oldStatus.resolve({ ...previewWorkflowStatus, jobId, provenance: "synthetic_fixture" }));
    expect(result.current.workflowStatus).toBeNull();
    expect(result.current.workflowLoading).toBe(true);
    expect(status).toHaveBeenCalledTimes(2);
    expect(handoffs).not.toHaveBeenCalled();

    await act(async () => {
      newInventory.resolve(scan.inventory);
      newStatus.resolve({ ...previewWorkflowStatus, jobId, provenance: "live_repository" });
    });
    expect(result.current).toMatchObject({ inventory: scan.inventory, provenance: "live_repository", jobProvenance: "live_repository",
      scanLoading: false, workflowLoading: false });
  });

  it("clears prior scan evidence on selection and ignores superseded results and errors", async () => {
    const first = mockScan("scan-first");
    const second = mockScan("scan-second");
    const third = mockScan("scan-third");
    const staleSuccess = deferred<typeof first.inventory>();
    const staleError = deferred<typeof second.inventory>();
    const latest = deferred<typeof third.inventory>();
    vi.spyOn(archpilotApi, "getInventory").mockResolvedValueOnce(first.inventory).mockReturnValueOnce(staleSuccess.promise)
      .mockReturnValueOnce(staleError.promise).mockReturnValueOnce(latest.promise);
    const scans = { "scan-first": first, "scan-second": second, "scan-third": third };
    vi.spyOn(archpilotApi, "getFindings").mockImplementation(async id => scans[id as keyof typeof scans].findings);
    vi.spyOn(archpilotApi, "getScanHealth").mockImplementation(async id => scans[id as keyof typeof scans].health);
    localStorage.setItem("archpilot.activeScanId", first.inventory.scanId);
    const { result } = renderHook(useConsole, { wrapper: ConsoleProvider });
    await waitFor(() => expect(result.current.inventory?.scanId).toBe(first.inventory.scanId));

    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refreshAll(); });
    act(() => result.current.setActiveScanId(second.inventory.scanId));
    expect(result.current).toMatchObject({ activeScanId: second.inventory.scanId, inventory: null, findings: null, scanHealth: null,
      provenance: "unavailable", scanLoading: true });
    act(() => result.current.setActiveScanId(third.inventory.scanId));
    await act(async () => staleError.reject(new Error("superseded scan error")));
    expect(result.current).toMatchObject({ activeScanId: third.inventory.scanId, inventory: null, scanError: null, scanLoading: true });
    await act(async () => latest.resolve(third.inventory));
    await act(async () => {
      staleSuccess.resolve(first.inventory);
      await refresh;
    });
    expect(result.current).toMatchObject({ inventory: third.inventory, findings: third.findings, scanHealth: third.health,
      provenance: "live_repository", scanError: null, scanLoading: false });
  });

  it("does not attach a superseded job's late handoffs, proposals, or report to the new job", async () => {
    const firstId = "a".repeat(64);
    const secondId = "b".repeat(64);
    const firstStatus = { ...previewWorkflowStatus, jobId: firstId, provenance: "synthetic_fixture" as const };
    const secondStatus = { ...previewWorkflowStatus, jobId: secondId, provenance: "live_repository" as const };
    const oldHandoffs = deferred<typeof previewHandoffs>();
    const oldProposals = deferred<typeof previewProposals>();
    const oldReport = deferred<typeof previewMorningReport>();
    const newStatus = deferred<typeof secondStatus>();
    vi.spyOn(archpilotApi, "getWorkflowStatus").mockResolvedValueOnce(firstStatus).mockReturnValueOnce(newStatus.promise);
    vi.spyOn(archpilotApi, "getWorkflowHandoffs").mockReturnValueOnce(oldHandoffs.promise)
      .mockResolvedValueOnce({ ...previewHandoffs, jobId: secondId, checkpointId: "second-checkpoint" });
    vi.spyOn(archpilotApi, "getWorkflowProposals").mockReturnValueOnce(oldProposals.promise)
      .mockResolvedValueOnce({ ...previewProposals, jobId: secondId });
    vi.spyOn(archpilotApi, "getWorkflowReport").mockReturnValueOnce(oldReport.promise)
      .mockResolvedValueOnce({ ...previewMorningReport, jobId: secondId, title: "Second report" });
    localStorage.setItem("archpilot.activeJobId", firstId);
    const { result } = renderHook(useConsole, { wrapper: ConsoleProvider });
    await waitFor(() => expect(result.current.workflowStatus?.jobId).toBe(firstId));
    expect(result.current.jobProvenance).toBe("synthetic_fixture");
    act(() => result.current.setActiveJobId(secondId));
    expect(result.current).toMatchObject({ activeJobId: secondId, workflowStatus: null, handoffs: null, proposals: null,
      morningReport: null, jobProvenance: "unavailable", workflowLoading: true });
    await act(async () => newStatus.resolve(secondStatus));
    await act(async () => {
      oldHandoffs.resolve({ ...previewHandoffs, jobId: firstId });
      oldProposals.resolve({ ...previewProposals, jobId: firstId });
      oldReport.resolve({ ...previewMorningReport, jobId: firstId });
    });
    expect(result.current).toMatchObject({ workflowStatus: secondStatus, jobProvenance: "live_repository", workflowLoading: false,
      handoffs: { jobId: secondId, checkpointId: "second-checkpoint" }, proposals: { jobId: secondId },
      morningReport: { jobId: secondId, title: "Second report" } });
  });

  it("does not adopt late dispatch receipts after the operator changes selection or mode", async () => {
    const scan = mockScan("selected-scan");
    const lateScan = deferred<{ scanId: string; repository: typeof scan.inventory.repository }>();
    const lateJob = deferred<typeof previewWorkflowStatus>();
    vi.spyOn(archpilotApi, "startScan").mockReturnValueOnce(lateScan.promise);
    vi.spyOn(archpilotApi, "startWorkflow").mockReturnValueOnce(lateJob.promise);
    const inventory = vi.spyOn(archpilotApi, "getInventory").mockResolvedValue(scan.inventory);
    vi.spyOn(archpilotApi, "getFindings").mockResolvedValue(scan.findings);
    vi.spyOn(archpilotApi, "getScanHealth").mockResolvedValue(scan.health);
    const status = vi.spyOn(archpilotApi, "getWorkflowStatus");
    const { result } = renderHook(useConsole, { wrapper: ConsoleProvider });
    let scanRun!: Promise<void>;
    let workflowRun!: Promise<void>;
    act(() => {
      scanRun = result.current.runScan("shop", "main");
      workflowRun = result.current.runWorkflow({ repository: "shop", commit: "a".repeat(40), approveModelEvidence: true });
      result.current.setActiveScanId(scan.inventory.scanId);
    });
    await act(async () => {
      lateScan.resolve({ scanId: "late-scan", repository: scan.inventory.repository });
      await scanRun;
    });
    expect(result.current.inventory?.scanId).toBe(scan.inventory.scanId);
    expect(inventory).not.toHaveBeenCalledWith("late-scan");
    act(() => result.current.setDataMode("preview"));
    await act(async () => {
      lateJob.resolve({ ...previewWorkflowStatus, jobId: "b".repeat(64) });
      await workflowRun;
    });
    expect(result.current.workflowStatus?.jobId).toBe(previewWorkflowStatus.jobId);
    expect(status).not.toHaveBeenCalled();
    expect(localStorage.getItem("archpilot.activeJobId")).toBeNull();
  });

  it("rejects current dispatch receipts for a different repository or pinned commit", async () => {
    const commit = "a".repeat(40);
    const differentCommit = "b".repeat(40);
    const repository = { ...previewInventory.repository, alias: "shop", commit };
    const startScan = vi.spyOn(archpilotApi, "startScan")
      .mockResolvedValueOnce({ scanId: "wrong-alias", repository: { ...repository, alias: "other" } })
      .mockResolvedValueOnce({ scanId: "wrong-commit", repository: { ...repository, commit: differentCommit } });
    const startWorkflow = vi.spyOn(archpilotApi, "startWorkflow")
      .mockResolvedValueOnce({ ...previewWorkflowStatus, repository: "other", commit })
      .mockResolvedValueOnce({ ...previewWorkflowStatus, repository: "shop", commit: differentCommit });
    const inventory = vi.spyOn(archpilotApi, "getInventory");
    const status = vi.spyOn(archpilotApi, "getWorkflowStatus");
    const { result } = renderHook(useConsole, { wrapper: ConsoleProvider });
    await act(async () => {
      await expect(result.current.runScan("shop", "main")).rejects.toThrow("Scan receipt does not match");
      await expect(result.current.runScan("shop", commit)).rejects.toThrow("Scan receipt does not match");
      const input = { repository: "shop", commit, approveModelEvidence: true };
      await expect(result.current.runWorkflow(input)).rejects.toThrow("Workflow receipt does not match");
      await expect(result.current.runWorkflow(input)).rejects.toThrow("Workflow receipt does not match");
    });
    expect(startScan).toHaveBeenCalledTimes(2);
    expect(startWorkflow).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ activeScanId: null, activeJobId: null, inventory: null, workflowStatus: null });
    expect(inventory).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it("requires branch-scan details to match the commit resolved in its receipt", async () => {
    const scan = mockScan("branch-scan");
    const repository = { ...scan.inventory.repository, alias: "shop" };
    vi.spyOn(archpilotApi, "startScan").mockResolvedValue({ scanId: scan.inventory.scanId, repository });
    const wrongCommit = "b".repeat(40);
    vi.spyOn(archpilotApi, "getInventory").mockResolvedValueOnce({ ...scan.inventory, repository: { ...repository, commit: wrongCommit } })
      .mockResolvedValueOnce({ ...scan.inventory, repository });
    vi.spyOn(archpilotApi, "getFindings").mockResolvedValueOnce({ ...scan.findings, commit: wrongCommit }).mockResolvedValueOnce(scan.findings);
    vi.spyOn(archpilotApi, "getScanHealth").mockResolvedValueOnce({ ...scan.health, commit: wrongCommit }).mockResolvedValueOnce(scan.health);
    const { result } = renderHook(useConsole, { wrapper: ConsoleProvider });
    await act(() => result.current.runScan("shop", "main"));
    expect(result.current.inventory).toBeNull();
    expect(result.current.scanError).toMatch(/does not match the selected scan/);
    await act(() => result.current.refreshAll());
    expect(result.current.inventory?.repository).toEqual(repository);
    expect(result.current.scanError).toBeNull();
  });

  it("toggles between dark and light themes", async () => {
    const user = userEvent.setup();
    render(<App />);
    const toggleBtn = screen.getByRole("button", { name: /Switch to light theme/i });
    await user.click(toggleBtn);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    await user.click(screen.getByRole("button", { name: /Switch to dark theme/i }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("passes axe accessibility checks on Overview", async () => {
    const { container } = render(<App />);
    await waitFor(() => {
      expect(screen.getByText("Backend Offline")).toBeInTheDocument();
    });
    const results = await axe.run(container);
    expect(results.violations).toEqual([]);
  });

  it("handles live backend scan, error states, and workflow inspection", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      if (url === "/api/ready") return new Response(JSON.stringify({ status: "ready" }), { status: 200 });
      if (url === "/api/integrations") return new Response(JSON.stringify(previewIntegrations), { status: 200 });
      if (url === "/api/repository-scans" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.repository === "badrepo") {
          return new Response(
            JSON.stringify({ error: { code: "REPOSITORY_NOT_APPROVED", message: "Repository alias is not approved.", requestId: "r-1" } }),
            { status: 404 }
          );
        }
        return new Response(
          JSON.stringify({ scanId: previewInventory.scanId, repository: previewInventory.repository }),
          { status: 201 }
        );
      }
      if (url === `/api/repository-scans/${previewInventory.scanId}`) {
        return Response.json({ ...previewInventory, layerDistribution: { ...previewInventory.layerDistribution, shared: 1 },
          graph: { ...previewInventory.graph, files: [
            ...previewInventory.graph.files, { path: "lib/shared/shared_policy.dart", project: ".", layer: "shared" }
          ] },
          sonarBaseline: { status: "matched", project: "fixture-shop", branch: "main", requestedRevision: previewInventory.repository.commit,
            analyzedRevision: previewInventory.repository.commit, analyzedAt: "2026-01-01T00:00:00Z", observedAt: "2026-01-01T00:00:00Z",
            analysisId: "fixture-analysis", gate: "OK", candidateVerified: false } });
      }
      if (url === `/api/repository-scans/${previewInventory.scanId}/findings`) {
        return new Response(JSON.stringify(previewFindings), { status: 200 });
      }
      if (url === `/api/repository-scans/${previewInventory.scanId}/health`) {
        return new Response(JSON.stringify(previewHealth), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Not found", requestId: "r-404" } }), { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Backend Connected")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Repository Scanner/i }));
    const repoInput = screen.getByLabelText("Approved Repository Alias");
    await user.clear(repoInput);
    await user.type(repoInput, "badrepo");
    await user.click(screen.getByRole("button", { name: /Start Architecture Scan/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Repository alias is not approved.");

    await user.clear(repoInput);
    await user.type(repoInput, "shoplite");
    await user.click(screen.getByRole("button", { name: /Start Architecture Scan/i }));
    expect(await screen.findByText(/13\/100 \(complete\)/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Architecture Explorer/i }));
    expect(screen.getByRole("button", { name: "Layer View" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("shared_policy.dart")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Overview" }));
    expect(await screen.findByText(`Matched analyzed revision: ${previewInventory.repository.commit}`)).toBeInTheDocument();
    expect(screen.getByText(/Quality gate: OK/)).toBeInTheDocument();
    expect(screen.getByText("Candidate not independently analyzed.")).toBeInTheDocument();
  });
});
