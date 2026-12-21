import { writeSync } from "node:fs";
import { ArchitectureWorkflows } from "../../src/orchestration/service.js";
import { commit, fixtureConfig, modelFixture, scanFixture } from "./workflow-fixture.js";

const [, , root, mode, existingId] = process.argv;
const fetchFixture = modelFixture();
const scan = scanFixture();
let scanCalls = 0;
let fetchCalls = 0;
const service = new ArchitectureWorkflows(fixtureConfig(root), {
  request(...args) { fetchCalls++; return fetchFixture(...args); },
  scan(...args) { scanCalls++; return scan(...args); },
  checkpoint(job) {
    if (mode === "interrupt" && job.checkpoint?.phase === "after_superstep" && job.memory.auditor) {
      writeSync(1, job.id);
      process.exit(73);
    }
  }
});
try {
  const jobId = mode === "resume" ? existingId : service.start("shop", commit, true).jobId;
  if (mode === "resume") service.resumePending();
  await service.wait();
  const result = service.status(jobId);
  console.log(JSON.stringify({ status: result.status, executions: result.executions,
    starts: result.activity.filter(entry => entry.event === "workflow.step.started").map(entry => entry.node),
    requests: result.modelRequests.map(attempt => attempt.node), scanCallsInResume: scanCalls, modelCallsInResume: fetchCalls }));
} finally { await service.close(); }
