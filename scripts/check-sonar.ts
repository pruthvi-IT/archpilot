import { ownSonarProject, readSonar } from "../src/sonar.js";
import { shaPattern } from "../src/architecture/snapshot.js";

const [, , revision, branch = "main", extra] = process.argv;
if (!revision || !shaPattern.test(revision) || extra) {
  console.error("Usage: check-sonar.ts <full lowercase ArchPilot commit SHA> [branch]");
  process.exitCode = 1;
} else {
  const report = await readSonar({ project: ownSonarProject, branch, scope: "archpilot" }, revision,
    process.env.SONAR_TOKEN, AbortSignal.timeout(15_000));
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== "matched") process.exitCode = 1;
}
