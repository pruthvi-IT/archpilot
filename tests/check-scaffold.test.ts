import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { readFileSync } = vi.hoisted(() => ({ readFileSync: vi.fn() }));
vi.mock("node:fs", () => ({ readFileSync }));

let originalExitCode: typeof process.exitCode;

beforeEach(() => {
  originalExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.resetModules();
  readFileSync.mockReset();
  vi.stubEnv("OMEGA_ALLOW_SCAFFOLD_TOOLS", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("scaffold release guard", () => {
  it("blocks release and identifies every stub marker in each input", async () => {
    readFileSync.mockReturnValue("replaceBeforeProduction: true omega-init-scaffold scaffoldStatus");
    await import("../scripts/check-scaffold.js");
    expect(process.exitCode).toBe(1);
    expect(readFileSync.mock.calls).toEqual([["tools.ts", "utf8"], ["omega.capabilities.json", "utf8"]]);
    for (const file of ["tools.ts", "omega.capabilities.json"]) {
      for (const marker of ["replaceBeforeProduction: true", "omega-init-scaffold", "scaffoldStatus"]) {
        expect(console.error).toHaveBeenCalledWith(`- ${file}: ${marker}`);
      }
    }
    expect(console.log).not.toHaveBeenCalled();
  });

  it("passes when neither input contains stub markers", async () => {
    readFileSync.mockReturnValue("reviewed implementation");
    await import("../scripts/check-scaffold.js");
    expect(process.exitCode).toBeUndefined();
    expect(console.log).toHaveBeenCalledWith("No blocking scaffold tool markers found.");
    expect(console.error).not.toHaveBeenCalled();
  });

  it("preserves the existing behavior of skipping an unreadable input", async () => {
    readFileSync.mockImplementation(() => { throw new Error("unreadable"); });
    await import("../scripts/check-scaffold.js");
    expect(process.exitCode).toBeUndefined();
    expect(console.log).toHaveBeenCalledWith("No blocking scaffold tool markers found.");
  });

  it("does not let an unreadable input hide markers in the other input", async () => {
    readFileSync.mockImplementationOnce(() => { throw new Error("unreadable"); });
    readFileSync.mockReturnValue("scaffoldStatus");
    await import("../scripts/check-scaffold.js");
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith("- omega.capabilities.json: scaffoldStatus");
  });

  it("preserves the explicit local-experiment override without enabling it in CI", async () => {
    vi.stubEnv("OMEGA_ALLOW_SCAFFOLD_TOOLS", "1");
    readFileSync.mockReturnValue("scaffoldStatus");
    await import("../scripts/check-scaffold.js");
    expect(process.exitCode).toBeUndefined();
    expect(console.error).not.toHaveBeenCalled();
  });
});
