import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { ArchitectureWorkflows } from "../src/orchestration/service.js";
import { ShiftRunner, shiftSettings, type ShiftSettings } from "../src/orchestration/shift.js";
import { commit, fixtureConfig, modelFixture, scanFixture } from "./fixtures/workflow-fixture.js";

const branch = { branches: { shop: "main" }, durationMs: 7000, pollMs: 40, maxJobs: 3, headRetryLimit: 2 } satisfies ShiftSettings;

it("enforces six hours and an explicitly approved branch in operator config", () => {
  const config = fixtureConfig(tmpdir());
  const env = { ARCHPILOT_SHIFT_BRANCHES: '{"shop":"main"}' };
  expect(shiftSettings(config, env).durationMs).toBe(21_600_000);
  expect(() => shiftSettings(config, { ...env, ARCHPILOT_SHIFT_HOURS: "5" })).toThrow("ARCHPILOT_SHIFT_HOURS");
  expect(() => shiftSettings(config, { ARCHPILOT_SHIFT_BRANCHES: '{"shop":"../main"}' })).toThrow("Shift requires");
  expect(() => shiftSettings(config, { ARCHPILOT_SHIFT_BRANCHES: '{"unauthorized":"main"}' })).toThrow("Shift requires");
});

it("keeps scheduled admissions separate from interactive jobs and older request budgets", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-shift-budget-"));
  const request = vi.fn(modelFixture());
  const first = new ArchitectureWorkflows(fixtureConfig(root, 12), { request, scan: scanFixture() });
  const next = new ArchitectureWorkflows(fixtureConfig(root, 4), { request, scan: scanFixture() });
  try {
    first.interrupt();
    const interactive = first.start("shop", commit, true);
    const old = first.scheduleSnapshot("shop", commit);
    const scheduled = next.scheduleSnapshot("shop", commit);
    expect(new Set([interactive.jobId, old.jobId, scheduled.jobId]).size).toBe(3);
    expect(next.scheduleSnapshot("shop", commit).jobId).toBe(scheduled.jobId);
    await expect(next.runScheduled(interactive.jobId)).rejects.toThrow("request budget changed");
    await expect(next.runScheduled(old.jobId)).rejects.toThrow("request budget changed");
    expect(request).not.toHaveBeenCalled();
  } finally { await first.close(); await next.close(); await rm(root, { recursive: true, force: true }); }
});

it("accelerated smoke: real Omega cadence and workflows, duplicated HEAD, new commit, provider quota and final report", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-shift-smoke-"));
  const settings = { ...branch, maxJobs: 2 };
  const config = fixtureConfig(root);
  let attempts = 0;
  const request = vi.fn(modelFixture({ before: () => ++attempts === 5 ? new Response(null, { status: 429 }) : undefined }));
  const workflow = new ArchitectureWorkflows(config, { request, scan: scanFixture() });
  let polls = 0;
  const head = vi.fn(async () => ++polls <= 2 ? commit : "b".repeat(40));
  const runner = new ShiftRunner(config, settings, { workflow, head });
  try {
    const signal = new AbortController().signal;
    const outcome = await runner.run(signal);
    expect(outcome).toMatchObject({ state: "finished", mode: "read_only_analysis", tirion: "not_dispatched", elapsedMs: expect.any(Number),
      snapshots: [{ commit, status: "succeeded" }, { commit: "b".repeat(40), status: "failed", failure: "PROVIDER_QUOTA" }] });
    expect(outcome!.elapsedMs).toBeGreaterThanOrEqual(settings.durationMs);
    expect(outcome!.startedAt).not.toBe(outcome!.endedAt);
    expect(outcome!.events[0]).toMatchObject({ kind: "shift.started", code: "never_run" });
    expect(outcome!.events.filter(event => event.kind === "snapshot.reserved")).toHaveLength(2);
    expect(head).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenCalledTimes(5);
    expect(await runner.report()).toMatchObject({ modelRequestsUsed: 5, distinctFindings: 2, snapshots: [
      { workflow: { completedSteps: ["input", "scan", "auditor", "strategist", "guardian", "final"] } },
      { report: { failure: "PROVIDER_QUOTA" } }
    ] });
    const app = buildApp({ ...config, gemini: { ...config.gemini, apiKey: undefined } });
    try {
      const status = await app.inject("/shifts/latest");
      expect(status.json().shift).toMatchObject({ state: "finished", snapshots: [{ commit, status: "succeeded" }, { commit: "b".repeat(40), status: "failed", failure: "PROVIDER_QUOTA" }] });
      const report = await app.inject("/shifts/latest/report");
      expect(report.json().report).toMatchObject({ distinctFindings: 2, modelRequestsUsed: 5, modelRequestCeiling: 16 });
      expect(report.body).not.toMatch(/sourceIds|private-repo-canary|"(?:binding|epoch|checkpoint|workflow|report)":\s*\{[^}]*"(?:sourceId|policyId|evidence)"/);
      const history = await app.inject("/architecture-workflows");
      expect(history.json().workflows).toHaveLength(2);
      expect(history.body).not.toMatch(/sourceId|checkpoint|modelRequests|owner/);
      expect((await app.inject(`/architecture-workflows/${outcome!.snapshots[0].jobId}`)).json().completedSteps).toContain("auditor");
    } finally { await app.close(); }
    expect(await runner.run(signal)).toBeNull();
    expect(request).toHaveBeenCalledTimes(5);
  } finally { runner.close(); await workflow.close(); await rm(root, { recursive: true, force: true }); }
}, 25_000);

it("withholds rebound or unproven shift rows and refuses aggregates when any scheduled source cannot be verified", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-shift-source-"));
  const base = fixtureConfig(root);
  const config = { ...base, gemini: { ...base.gemini, apiKey: undefined } };
  const sources = new Map([...config.architecture.sources,
    ["kept", { kind: "github", slug: "example/kept" }], ["head-only", { kind: "github", slug: "example/head-only" }]]);
  const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const snapshot = (alias: string, commit: string) => ({ alias, commit, key: digest([alias, sources.get(alias), commit]),
    jobId: digest(alias), status: "succeeded" });
  const at = "2026-10-01T00:00:00.000Z";
  const snapshots = [snapshot("shop", commit), snapshot("kept", "b".repeat(40))];
  const shift = { key: "test-shift", state: "finished", startedAt: at, endedAt: at, plannedEndAt: at,
    sourceIds: Object.fromEntries([...sources].map(([alias, source]) => [alias, digest(source)])), snapshots, events: [
      { at, kind: "shift.started" }, { at, kind: "snapshot.reserved", alias: "shop" }, { at, kind: "snapshot.bound", alias: "kept" },
      { at, kind: "snapshot.head_failed", alias: "head-only", code: "SOURCE_UNAVAILABLE" }, { at, kind: "shift.finished" }
    ] };
  const totals = { distinctFindings: 5, distinctReviewReadyPlans: 2, modelRequestsUsed: 8, modelRequestCeiling: 24 };
  const db = new DatabaseSync(join(root, "shifts.sqlite"));
  try {
    db.exec("CREATE TABLE shifts (key TEXT PRIMARY KEY, started TEXT, active INTEGER, owner INTEGER, state TEXT); CREATE TABLE reports (key TEXT PRIMARY KEY, report TEXT)");
    db.prepare("INSERT INTO shifts VALUES (?,?,0,NULL,?)").run(shift.key, at, JSON.stringify(shift));
    db.prepare("INSERT INTO reports VALUES (?,?)").run(shift.key, JSON.stringify(totals));
    async function read(approved = sources) {
      const app = buildApp({ ...config, architecture: { ...config.architecture, sources: approved } });
      try {
        const status = await app.inject("/shifts/latest");
        const report = await app.inject("/shifts/latest/report");
        expect(status.statusCode).toBe(200);
        expect(report.statusCode).toBe(200);
        expect(status.body + report.body).not.toMatch(/sourceIds|private-repo-canary|test-shift/);
        return { shift: status.json().shift, report: report.json().report };
      } finally { await app.close(); }
    }
    const current = await read();
    expect(current.shift.events).toEqual(shift.events);
    expect(current.report).toMatchObject(totals);
    const rebound = (alias: string) => new Map(sources).set(alias, { kind: "github", slug: "example/rebound" });
    const changed = await read(rebound("shop"));
    expect(changed.shift.snapshots).toEqual([{ alias: "kept", commit: snapshots[1].commit, jobId: snapshots[1].jobId, status: "succeeded" }]);
    expect(changed.shift.events).toEqual(shift.events.filter(event => event.alias !== "shop"));
    expect(changed.report).toBeNull();
    const changedHeadOnly = await read(rebound("head-only"));
    expect(changedHeadOnly.shift.snapshots).toEqual(current.shift.snapshots);
    expect(changedHeadOnly.shift.events).toEqual(shift.events.filter(event => event.alias !== "head-only"));
    expect(changedHeadOnly.report).toBeNull();

    // A legacy shift can prove each source-bound snapshot key, but not its alias events or total coverage.
    db.prepare("UPDATE shifts SET state=?").run(JSON.stringify({ ...shift, sourceIds: undefined,
      snapshots: [...snapshots, { ...snapshots[0], key: "unverifiable" }] }));
    const legacy = await read();
    expect(legacy.shift.snapshots).toEqual(current.shift.snapshots);
    expect(legacy.shift.events).toEqual(shift.events.filter(event => event.alias === undefined));
    expect(legacy.report).toBeNull();
    expect((await read(rebound("shop"))).shift.snapshots).toEqual(changed.shift.snapshots);
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

it("resumes the same shift and existing Omega checkpoint without repeating a completed agent or fetching a duplicate snapshot", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-shift-resume-"));
  const config = fixtureConfig(root);
  const firstStop = new AbortController();
  const firstModel = vi.fn(modelFixture());
  const first = new ArchitectureWorkflows(config, { request: firstModel, scan: scanFixture(), checkpoint(job) {
    if (job.checkpoint?.completedNodeIds.includes("auditor")) firstStop.abort();
  } });
  const initial = new ShiftRunner(config, branch, { workflow: first, head: async () => commit });
  let start: string | undefined;
  try {
    const paused = await initial.run(firstStop.signal);
    expect(paused).toMatchObject({ state: "paused", snapshots: [{ commit, status: "queued" }] });
    start = paused!.startedAt;
    expect(firstModel).toHaveBeenCalledTimes(2);
  } finally { initial.close(); await first.close(); }
  const nextStop = new AbortController();
  const nextModel = vi.fn(modelFixture());
  const scan = vi.fn(scanFixture());
  const next = new ArchitectureWorkflows(config, { request: nextModel, scan });
  const resumed = new ShiftRunner(config, branch, { workflow: next, head: async () => { nextStop.abort(); return commit; } });
  try {
    const result = await resumed.run(nextStop.signal, true);
    expect(result).toMatchObject({ startedAt: start, snapshots: [{ commit, status: "succeeded" }] });
    expect(result?.events).toContainEqual(expect.objectContaining({ kind: "shift.resumed" }));
    expect(nextModel).toHaveBeenCalledTimes(2);
    expect(scan).not.toHaveBeenCalled();
    expect((await resumed.report())?.snapshots[0]).toMatchObject({ workflow: { executions: 2 } });
  } finally { resumed.close(); await next.close(); await rm(root, { recursive: true, force: true }); }
}, 25_000);

it("bounds reference failures and does not dispatch a model for an unavailable snapshot", async () => {
  const root = await mkdtemp(join(tmpdir(), "archpilot-shift-retry-"));
  const config = fixtureConfig(root);
  const request = vi.fn(modelFixture());
  const workflow = new ArchitectureWorkflows(config, { request });
  const head = vi.fn().mockRejectedValue(new Error("must not leak upstream body"));
  const runner = new ShiftRunner(config, { ...branch, durationMs: 12_000, pollMs: 20 }, { workflow, head });
  const stop = new AbortController();
  const running = runner.run(stop.signal);
  try {
    await vi.waitFor(() => {
      const events = runner.status()?.events ?? [];
      const limit = events.findIndex(event => event.kind === "snapshot.head_retry_limit");
      expect(limit).toBeGreaterThanOrEqual(0);
      expect(events.slice(limit + 1).filter(event => event.kind === "shift.poll").length).toBeGreaterThanOrEqual(2);
    }, { timeout: 10_000 });
    stop.abort();
    const result = await running;
    expect(result?.state).toBe("paused");
    expect(head).toHaveBeenCalledTimes(2);
    expect(request).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("must not leak");
  } finally {
    stop.abort();
    await running.catch(() => undefined);
    runner.close();
    await workflow.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
