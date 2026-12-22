import { afterEach, describe, expect, it, vi } from "vitest";
import { archpilotApi, ArchPilotApiError, validateRepositoryAlias, validateRevision } from "../src/api/client";

describe("API input validation", () => {
  it("accepts the backend's approved alias syntax", () => {
    expect(validateRepositoryAlias(" shop ")).toBe("shop");
    expect(validateRepositoryAlias("my-repo-1")).toBe("my-repo-1");
    expect(validateRepositoryAlias("1" + "a".repeat(39))).toBe("1" + "a".repeat(39));
  });

  it.each(["My-repo", "my_repo", "-my-repo", "a".repeat(41), "C:\\Users\\pruth\\repo", "/etc/passwd", "../secret"])(
    "rejects invalid repository alias %s", alias => {
      expect(() => validateRepositoryAlias(alias)).toThrow(/approved repository alias/);
    }
  );

  it.each(["main", "release/Stable_1.2", "_feature/team-1", "b109651b2dd4bf4c605b0fc7e27da57dea956777"])(
    "accepts explicit revision %s", revision => {
      expect(validateRevision(` ${revision} `)).toBe(revision);
    }
  );

  it.each([
    "HEAD", "../main", "refs//main", "--help", "main~1", "main.lock", "main.lock/branch", "main..other",
    "release/.dev", "release/-dev", "release/dev.", "/main", "main/", "https://github.com/a/b", "main\\branch",
    "a".repeat(64), Array(3).fill("b".repeat(43)).join("/")
  ])("rejects invalid revision %s", revision => {
    expect(() => validateRevision(revision)).toThrow(/explicit branch name or a full lowercase/);
  });
});

describe("archpilotApi runtime validation & error handling", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates /integrations response with Zod", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            gemini: { status: "not_configured", model: "google:gemini-3.5-flash" },
            tirion: { status: "disabled", repositoryWrites: "blocked", isolation: "not_verified" }
          }),
          { status: 200 }
        )
      )
    );

    const res = await archpilotApi.getIntegrations();
    expect(res.gemini.status).toBe("not_configured");
    expect(res.tirion.repositoryWrites).toBe("blocked");
  });

  it("parses structured Fastify error responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "REPOSITORY_NOT_APPROVED",
              message: "Repository alias is not approved.",
              requestId: "req-123"
            }
          }),
          { status: 404 }
        )
      )
    );

    await expect(archpilotApi.startScan("unknown", "main")).rejects.toMatchObject({
      name: "ArchPilotApiError",
      status: 404,
      code: "REPOSITORY_NOT_APPROVED",
      requestId: "req-123"
    } satisfies Partial<ArchPilotApiError>);
  });

  it("rejects mismatched backend schema payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ unexpected: true }), { status: 200 }))
    );

    await expect(archpilotApi.getHealth()).rejects.toMatchObject({
      code: "SCHEMA_MISMATCH"
    });
  });
});
