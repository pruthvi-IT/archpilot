import { pathToFileURL } from "node:url";
import { ConfigError } from "../src/config.js";
import { checkGemini, GeminiCheckError } from "../src/gemini.js";

export { checkGemini };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await checkGemini()));
  } catch (error) {
    console.error(error instanceof GeminiCheckError || error instanceof ConfigError ? error.message : "Gemini connectivity check failed.");
    process.exitCode = 1;
  }
}
