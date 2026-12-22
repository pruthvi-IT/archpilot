# ArchPilot Frontend–Backend Integration Notes

The console uses the local Fastify API through the Vite same-origin proxy. Preview Fixture mode uses separate bundled data and never dispatches a live scan or workflow.

## 1. Local Same-Origin Boundary

The Fastify backend (`src/architecture/routes.ts`) intentionally blocks browser-origin requests via `localClient`:
- Rejects any request carrying an `Origin` header (`403 LOCAL_CLIENT_REQUIRED`).
- Rejects unexpected `Host` headers (DNS rebinding defense).

To integrate securely without weakening the backend:
- `frontend/vite.config.ts` configures a local-only `/api` proxy for both `vite dev` and `vite preview` bound to `127.0.0.1:5173`.
- The proxy enforces same-origin `Host` (`127.0.0.1` / `localhost`) and `Origin` matching on the frontend server, rejecting cross-origin requests with `403 SAME_ORIGIN_LOCAL_REQUIRED`.
- Only after verifying same-origin local access does the Node proxy strip `origin`/`referer` on the loopback hop to `http://127.0.0.1:3000`.

## 2. Live read-only endpoints

- `GET /repositories` returns `{ repositories }` with approved aliases and source kinds; local paths are never returned.
- `GET /architecture-workflows` returns `{ workflows }` with at most 50 persisted summaries for currently approved source bindings. Selecting a row opens the existing job, handoff, and proposal routes. A synthetic job remains synthetic even when read live. If the optional read-only workflow database cannot be opened, workflow reads return `503 WORKFLOW_STORAGE_UNAVAILABLE` without blocking repository scans.
- `GET /shifts/latest` returns `{ shift }`, and `GET /shifts/latest/report` returns `{ report }`. These reads never start, resume, or save a shift or report. Snapshot and alias-scoped event evidence is shown only for verified, currently approved source bindings. A missing shift or a report that is unfinished or cannot be bound to all its original sources is `null`; an unreadable shift database returns `503 SHIFT_STORAGE_UNAVAILABLE`. Individual snapshot details are available via their workflow job IDs.
- `GET /integrations` lists approved Sonar target bindings and the latest applicable persisted verification evidence for each binding, independently of the workflow history limit. Configuration is not proof of reachability; unknown facts are `null`. A passing target baseline is never candidate verification. Refresh the dashboard to reload these snapshots.

## 3. Local and CI verification

From the root, use `npm.cmd run backend` with approved repositories configured. In a second PowerShell window use `npm.cmd --prefix frontend run dev`, then open `http://127.0.0.1:5173`. A custom `ARCHPILOT_BACKEND_URL` must remain a bare HTTP origin on `127.0.0.1`. See [repository ingestion](../../docs/repository-ingestion.md) for the exact ShopLite composition-root policy.

CI installs both lockfiles, runs both test suites under coverage, typechecks both projects, and builds the frontend. SonarQube imports both LCOV reports; the frontend reports source paths relative to the repository root. No thresholds or rules are changed.

Run `npm.cmd audit` and `npm.cmd --prefix frontend audit` from the repository root to check both dependency trees, including test tooling. A clean report reflects the resolved lockfile and the registry's known advisories at the time of the check; it is not proof that the application has no vulnerabilities.

## 4. Verify genuine Step 11 evidence

Run these commands from the repository root in a normal PowerShell terminal. Keep credentials in the ignored `.env` or in your runtime environment; never put them in the frontend environment. The synthetic workflow needs `GEMINI_API_KEY` and the dedicated `ARCHPILOT_TIRION_GEMINI_API_KEY` (or its already-provisioned isolated worker profile).

```powershell
$env:ARCHPILOT_TIRION_EXECUTABLE = (Get-Command tirion -CommandType Application -ErrorAction Stop).Source
$env:ARCHPILOT_TIRION_DOCKER_EXECUTABLE = ''
$env:ARCHPILOT_PORT = '3012'
$env:ARCHPILOT_WORKFLOW_RUNS_DIR = Join-Path (Get-Location).Path ('runs\private\step11-synthetic-' + [guid]::NewGuid().ToString('N'))
node --env-file-if-exists=.env --import tsx scripts/run-synthetic-refactoring.ts --approve-synthetic-gemini-and-tirion --serve-dashboard
```

Keep this process running so the dashboard uses the exact fixture binding and workflow store. In a second terminal at the repository root:

```powershell
$env:ARCHPILOT_BACKEND_URL = 'http://127.0.0.1:3012'
npm.cmd --prefix frontend run dev -- --port 5184
```

Open `http://127.0.0.1:5184/` in Live Backend mode. Under **Agent Activity**, select `synthetic-quote`, then open **Refactoring Review**. A successful receipt shows a worker digest, `architecture_passed`, and before/after scores. Behavior remains `not_run` and candidate SonarQube analysis is separate. The view is not a replay mechanism: each verification creates its own fixture and reads its own store. Stop the harness with Ctrl+C to clean up that fixture.

For the public ShopLite baseline, no SonarQube token is required. If a configured project requires authentication, supply a `SONAR_TOKEN` with read access in the ignored `.env` or runtime environment. Start a separate loopback backend without model or worker credentials:

```powershell
@'
import { buildApp } from './src/app.ts';
import { loadConfig } from './src/config.ts';
const config = loadConfig({
  ARCHPILOT_PORT: '3013',
  SONAR_TOKEN: process.env.SONAR_TOKEN,
  ARCHPILOT_APPROVED_REPOSITORIES: '{"shoplite":{"kind":"github","slug":"pruthvi-IT/archpilot-demo"}}',
  ARCHPILOT_SONAR_TARGETS: '{"shoplite":{"project":"pruthvi-IT_archpilot-demo","branch":"main"}}',
  ARCHPILOT_ARCHITECTURE_POLICIES: '{"shoplite":{"classification":[{"path":"lib/main.dart","layer":"core","role":"composition"},{"path":"lib/app/shoplite_app.dart","layer":"core","role":"composition"}]}}'
});
await buildApp(config).listen({ host: config.host, port: config.port });
'@ | node --env-file-if-exists=.env --import tsx --input-type=module
```

In a second terminal at the repository root:

```powershell
$env:ARCHPILOT_BACKEND_URL = 'http://127.0.0.1:3013'
npm.cmd --prefix frontend run dev -- --port 5185
```

Open `http://127.0.0.1:5185/` in Live Backend mode. In **Repository Scanner**, use alias `shoplite` and revision `65482e8607c2a7775488fe635f578734d95d5e0d`. **Overview → SonarQube Scan Baseline** displays the analysis ID, analyzed revision, and quality gate only if the service confirms a match. This lookup does not start an Omega workflow, a shift, or a SonarQube analysis. The baseline belongs to the original commit and never verifies a candidate.
