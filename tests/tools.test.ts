import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSpec, JsonObject, ToolExecutionContext } from "@future-agi/omega-core";
import { scaffoldTools } from "../tools.js";
import agent from "../omega.agent.json" with { type: "json" };

function contextFor(learn: ToolExecutionContext["learn"]): ToolExecutionContext {
  return {
    runId: "test-run",
    traceId: "test-trace",
    sessionId: "test-session",
    agent: agent as AgentSpec,
    learn,
    get sandbox(): never { throw new Error("Stub must not access the sandbox"); },
    async remember(): Promise<never> { throw new Error("Stub must not write memory directly"); }
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("generated tool contracts", () => {
  it("registers exactly the capabilities declared by the agent", () => {
    expect(scaffoldTools.map(tool => tool.name)).toEqual(agent.tools);
    for (const tool of scaffoldTools) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: true });
      expect(tool.annotations?.evidence).toMatchObject({ required: true, maxPreviewChars: 1200 });
      expect(tool.annotations?.provenance).toEqual({ kind: "local", source: "omega init" });
    }
    expect(scaffoldTools[0].annotations?.approval?.mode).toBe("always");
    expect(scaffoldTools.slice(1).every(tool => tool.annotations?.readOnly)).toBe(true);
  });

  const inputs: JsonObject[] = [{}, { query: "reviewed docs", nested: { items: [1, null, true] } }];
  for (const tool of scaffoldTools) {
    it.each(inputs)(`${tool.name} preserves input and returns honest placeholder evidence: %j`, async input => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const learn = vi.fn<ToolExecutionContext["learn"]>().mockResolvedValue(undefined);
      // The stub only uses learn; no sandbox, memory, or external connector is supplied.
      const context = contextFor(learn);
      const result = await tool.execute(input, context);

      expect(result).toEqual({
        tool: tool.name,
        status: tool.name === "approval_request" ? "approval_required" : "stubbed",
        input,
        evidence: {
          source: "omega-init-scaffold",
          checkedAt: "2026-01-01T00:00:00.000Z",
          replaceBeforeProduction: true
        },
        next: "Replace this generated stub with a real connector or local tool implementation, then run eval and framework checks."
      });
      expect(learn).toHaveBeenCalledExactlyOnceWith({
        kind: "tool_success",
        content: `${tool.name} scaffold tool returned placeholder evidence. Replace it with a real implementation before production.`,
        confidence: 0.7,
        source: tool.name,
        tags: ["omega-init", "tool-stub", tool.name]
      });
    });

    it(`${tool.name} propagates a rejected learning hook instead of returning success`, async () => {
      const failure = new Error("learning unavailable");
      const learn = vi.fn<ToolExecutionContext["learn"]>().mockRejectedValue(failure);
      await expect(tool.execute({}, contextFor(learn))).rejects.toBe(failure);
      expect(learn).toHaveBeenCalledTimes(1);
    });
  }
});
