import { ConfigError, loadConfig } from "../src/config.js";
import { runTirionWorker, WorkerError } from "../src/tirion.js";

try {
  const result = await runTirionWorker(loadConfig().tirion);
  console.log(JSON.stringify({ worker: "tirion", ...result }));
} catch (error) {
  const code = error instanceof WorkerError ? error.code : error instanceof ConfigError ? "INVALID_CONFIG" : "CHECK_FAILED";
  console.error(JSON.stringify({ worker: "tirion", status: "failed", code }));
  process.exitCode = 1;
}
