import assert from "node:assert/strict";
import { createModelRelay, gatewayErrorCode } from "../src/docker-worker/gateway.ts";
import { jobOptions } from "../src/docker-worker/worker.ts";

// Load the real container modules with Node's native loader. Importing skips
// their main functions, so this check needs no Docker engine, secret or socket.
const relay = createModelRelay("AQ.synthetic.runtime.fixture", () => assert.fail("Unexpected provider request"));
const models = await relay("GET", "/v1/models");
assert.equal(models.status, 200);
assert.throws(() => createModelRelay("invalid key"), error => gatewayErrorCode(error) === "SECRET_INVALID_FORMAT");
assert.deepEqual(jobOptions(["probe", "30"]), { job: "probe", limit: 30 });
console.log("Gateway and worker passed native Node TypeScript strip-only execution.");
