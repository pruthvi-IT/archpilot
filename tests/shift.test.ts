import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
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
    expect(await runner.run(signal)).toBeNull();
    expect(request).toHaveBeenCalledTimes(5);
  } finally { runner.close(); await workflow.close(); await rm(root, { recursive: true, force: true }); }
}, 25_000);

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
