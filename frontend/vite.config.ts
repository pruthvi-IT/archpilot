import type { IncomingMessage, ServerResponse } from "node:http";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type ProxyOptions } from "vite";

const backendUrl = new URL(process.env.ARCHPILOT_BACKEND_URL ?? "http://127.0.0.1:3000");
if (backendUrl.protocol !== "http:" || backendUrl.hostname !== "127.0.0.1" || backendUrl.username || backendUrl.password ||
    backendUrl.pathname !== "/" || backendUrl.search || backendUrl.hash) {
  throw new Error("ARCHPILOT_BACKEND_URL must name a bare HTTP origin on 127.0.0.1.");
}
const LOCAL_HOST_RE = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;
const LOCAL_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;

function isSameOriginLocalRequest(req: IncomingMessage): boolean {
  const host = req.headers.host ?? "";
  if (!LOCAL_HOST_RE.test(host)) {
    return false;
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!LOCAL_ORIGIN_RE.test(origin)) {
      return false;
    }
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost !== host.toLowerCase()) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

const apiProxy: Record<string, ProxyOptions> = {
  "/api": {
    target: backendUrl.origin,
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/api/, ""),
    bypass(req: IncomingMessage, res: ServerResponse | undefined) {
      if (!isSameOriginLocalRequest(req)) {
        if (res) {
          res.statusCode = 403;
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              error: {
                code: "SAME_ORIGIN_LOCAL_REQUIRED",
                message: "Cross-origin or non-local requests to the ArchPilot proxy are blocked.",
                requestId: "proxy-guard"
              }
            })
          );
        }
        return false;
      }
      return undefined;
    },
    configure(proxy) {
      proxy.on("proxyReq", (proxyReq) => {
        // Backend intentionally blocks browser Origin headers; strip after enforcing same-origin above.
        proxyReq.removeHeader("origin");
        proxyReq.removeHeader("referer");
      });
    }
  }
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: apiProxy
  },
  preview: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: apiProxy
  }
});
