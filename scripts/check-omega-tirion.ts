import { ConfigError, loadConfig } from "../src/config.js";
import { checkOmegaTirion, OmegaTirionError } from "../src/omega-tirion.js";
import { WorkerError } from "../src/tirion.js";

try {
  const receipt = await checkOmegaTirion(loadConfig());
  console.log(JSON.stringify({ integration: "omega-tirion", ...receipt }));
} catch (error) {
  const code = error instanceof WorkerError || error instanceof OmegaTirionError ? error.code :
    error instanceof ConfigError ? "INVALID_CONFIG" : "CHECK_FAILED";
  const evidence = error instanceof WorkerError ? { relayCode: error.relayCode, upstreamStatus: error.upstreamStatus } : {};
  console.error(JSON.stringify({ integration: "omega-tirion", status: "failed", code, ...evidence,
    repositoryWrites: "blocked", isolation: "not_verified" }));
  process.exitCode = 1;
}
