import { afterEach, expect, it, vi } from "vitest";

// Exercise the real entrypoint and Omega echo runtime. Only terminal output is captured.
afterEach(() => {
  vi.restoreAllMocks();
});

it("runs the echo agent with its declared tool and skill registrations", async () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const guidance = vi.spyOn(console, "error").mockImplementation(() => {});
  await import("../quickstart.js");
  expect(output).toHaveBeenCalledWith(expect.stringContaining("hello from archpilot"));
  expect(guidance).toHaveBeenCalledWith("Next: omega dev opens Studio, where you can run this agent and see each step.");
}, 30_000);
