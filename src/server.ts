import { buildApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";

try {
  const config = loadConfig();
  const app = buildApp(config);
  try {
    await app.listen({ host: config.host, port: config.port });
    const stop = () => {
      void app.close().catch(() => {
        app.log.error({ code: "SHUTDOWN_FAILED" }, "server shutdown failed");
        process.exitCode = 1;
      });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch {
    await app.close();
    throw new Error("Listen failed");
  }
} catch (error) {
  console.error(JSON.stringify({ level: "error", code: error instanceof ConfigError ? "INVALID_CONFIG" : "STARTUP_FAILED",
    message: error instanceof ConfigError ? error.message : "Backend startup failed." }));
  process.exitCode = 1;
}
