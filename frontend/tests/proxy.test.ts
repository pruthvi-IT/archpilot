// @vitest-environment node
import { once } from "node:events";
import { createServer as createHttpServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer, preview, type InlineConfig } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const loopback = "127.0.0.1";
const upstreamPath = "/probe?source=proxy-test";

function listeningPort(server: Pick<Server, "address">): number {
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== loopback) {
    throw new Error("Expected a server listening on IPv4 loopback");
  }
  return address.port;
}

function postToProxy(port: number, origin: string) {
  return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const req = request({
      hostname: loopback,
      port,
      path: `/api${upstreamPath}`,
      method: "POST",
      agent: false,
      signal: AbortSignal.timeout(5_000),
      headers: { Origin: origin, Referer: `${origin}/console` }
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.once("error", reject);
      res.once("end", () => resolve({ status: res.statusCode, body }));
    });
    req.once("error", reject);
    req.end();
  });
}

describe.each(["dev", "preview"] as const)("Vite %s API proxy", (mode) => {
  const received: { method: string | undefined; url: string | undefined; headers: IncomingHttpHeaders }[] = [];
  const upstream = createHttpServer((req, res) => {
    received.push({ method: req.method, url: req.url, headers: req.headers });
    res.end("upstream response");
  });
  let proxy: { close(): Promise<void> } | undefined;
  let port: number;

  beforeAll(async () => {
    upstream.listen(0, loopback);
    await once(upstream, "listening");
    vi.stubEnv("ARCHPILOT_BACKEND_URL", `http://${loopback}:${listeningPort(upstream)}`);
    try {
      // Load the shipped proxy settings. Only use ephemeral listener ports and disable unrelated development work.
      const config: InlineConfig = {
        root: fileURLToPath(new URL("../", import.meta.url)),
        configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
        envDir: false,
        server: { port: 0, hmr: false, watch: null },
        preview: { port: 0 },
        optimizeDeps: { noDiscovery: true, include: [] }
      };
      if (mode === "dev") {
        const server = await createViteServer(config);
        proxy = server;
        if (!server.httpServer) throw new Error("Expected a Vite HTTP server");
        // Vite 6 resolves port 0 to its default in server.listen(); bind the real proxy to an OS-assigned port.
        const listening = once(server.httpServer, "listening");
        server.httpServer.listen(0, loopback);
        await listening;
        port = listeningPort(server.httpServer);
      } else {
        // Programmatic preview runs the real proxy without needing a prebuilt dist directory.
        const server = await preview(config);
        proxy = server;
        port = listeningPort(server.httpServer);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  afterAll(async () => {
    try {
      await proxy?.close();
    } finally {
      if (upstream.listening) {
        await new Promise<void>((resolve, reject) => {
          upstream.close((error) => error ? reject(error) : resolve());
        });
      }
    }
  });

  it("forwards a same-origin request but strips Origin and Referer before it reaches the upstream", async () => {
    const count = received.length;
    const response = await postToProxy(port, `http://${loopback}:${port}`);

    expect(response).toEqual({ status: 200, body: "upstream response" });
    expect(received).toHaveLength(count + 1);
    const forwarded = received[count];
    expect(forwarded).toMatchObject({ method: "POST", url: upstreamPath });
    expect(forwarded.headers).not.toHaveProperty("origin");
    expect(forwarded.headers).not.toHaveProperty("referer");
  });

  it.each([
    ["a non-loopback origin", () => "https://example.invalid"],
    ["a different loopback hostname", (port: number) => `http://localhost:${port}`],
    ["a different loopback port", () => `http://${loopback}`]
  ] as const)("rejects %s without forwarding to the upstream", async (_label, origin) => {
    const count = received.length;
    const response = await postToProxy(port, origin(port));

    expect(response.status).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: "SAME_ORIGIN_LOCAL_REQUIRED" } });
    expect(received).toHaveLength(count);
  });
});
