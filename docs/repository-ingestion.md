# Step 5: Read-only repository scans

## Approve and scan one repository

From normal PowerShell in the ArchPilot checkout, use Node.js 22.18+ and `npm.cmd ci`. In the backend terminal, choose **one** approval below. Enter a repository you have reviewed and whose committed source may be read and summarized locally. Approvals live in the backend launch environment, never in an HTTP request.

**Public GitHub:** Enter the exact `owner/repo`, not a URL. The service uses public, unauthenticated HTTPS and will refuse a private repository or redirect.

```powershell
$slug = Read-Host 'Approved public GitHub owner/repo'
$env:ARCHPILOT_APPROVED_REPOSITORIES = @{ shop = @{ kind = 'github'; slug = $slug } } | ConvertTo-Json -Compress
npm.cmd run backend
```

**Local Git:** Enter the absolute path to a normal, trusted local checkout root with its own `.git` directory. Select the trusted Git executable explicitly.

```powershell
$repo = (Resolve-Path -LiteralPath (Read-Host 'Approved local Flutter Git checkout') -ErrorAction Stop).Path
$env:ARCHPILOT_REPOSITORY_GIT_EXECUTABLE = (Get-Command git.exe -CommandType Application -ErrorAction Stop).Source
$env:ARCHPILOT_APPROVED_REPOSITORIES = @{ shop = @{ kind = 'local'; path = $repo } } | ConvertTo-Json -Compress
npm.cmd run backend
```

In a second terminal, use the backend's loopback address (adjust the port if configured):

```powershell
$base = 'http://127.0.0.1:3000'
$revision = Read-Host 'Explicit branch name or full lowercase commit SHA'
$body = @{ repository = 'shop'; revision = $revision } | ConvertTo-Json -Compress
$scan = Invoke-RestMethod -Method Post -Uri "$base/repository-scans" -ContentType 'application/json' -Body $body
$inventory = Invoke-RestMethod -Uri "$base/repository-scans/$($scan.scanId)"
$inventory | ConvertTo-Json -Depth 12
```

`POST` resolves the revision once and returns `201`, the receipt and a `Location` for the inventory. `GET` returns the retained result, including the repository identity, actual commit SHA, scan time, package and feature inventory, file layers, directed dependencies, external package names, unclassified paths, and counted warnings. Scans are synchronous, one at a time, with at most eight results retained in memory. Restarting loses results and is required to change the allowlist. Failed scans do not create a receipt. There is no approval endpoint and no remote browser interface. The server is only for trusted local operators and processes. Do not expose it on a network or put it behind a general-purpose reverse proxy. The [local console](../frontend/docs/BACKEND_INTEGRATION.md#1-local-same-origin-boundary) uses a loopback-only, same-origin proxy.

## ShopLite composition roots

For the approved `pruthvi-IT/archpilot-demo` repository, `lib/main.dart` only starts the app and `lib/app/shoplite_app.dart` wires its concrete dependencies. When the approved alias is `shoplite`, use this narrowly scoped `ARCHPILOT_ARCHITECTURE_POLICIES` JSON (merge it with any other alias policies):

```json
{"shoplite":{"classification":[{"path":"lib/main.dart","layer":"core","role":"composition"},{"path":"lib/app/shoplite_app.dart","layer":"core","role":"composition"}]}}
```

Do not apply this role to the entire `lib/app` directory or to feature screens. For outgoing edges from the two named files, the composition role bypasses AP001 (layer dependencies), AP002 (presentation boundaries), and AP006 (concrete repository dependencies) where those checks would otherwise apply. All other checks and existing thresholds remain in force. Declaration measurement treats interpolated strings as opaque literals and recognizes plain enums; enhanced enums and malformed or unsupported lexical forms still prevent a complete result.

## Boundaries and limitations

- Local ingestion uses read-only `git cat-file`, `git ls-tree`, and [`git hash-object`](https://git-scm.com/docs/git-hash-object) (without `-w` or filters) against a temporary, scanner-created Git admin directory and the approved checkout's vetted object store. The configured Git verifies legacy object IDs. Ingestion ignores the original worktree, Git configuration, hooks, index, remotes and replacement refs. Only explicit branch names (loose or packed) and full SHA-1 commit IDs are supported; tags, Git revision expressions, linked worktrees, alternate or partial object stores, and some advanced object-store layouts are not supported. Do not scan a local object store controlled by a concurrently hostile local process; filesystem path and link checks are not OS confinement or proof against races with a local writer.
- GitHub ingestion resolves branches in `refs/heads`, pins the commit's tree, and requests selected objects by the tree's blob IDs through the public [Git Blobs API](https://docs.github.com/en/rest/git/blobs?apiVersion=2026-03-10). It trusts GitHub's HTTPS object responses and checks the returned IDs, encoding, and decoded sizes against the pinned tree. There are no redirects, tokens, clones, or submodule fetches. Each blob read consumes public API quota; use an approved local checkout if the public quota is insufficient for the repository. Rate limits, truncated trees and restricted network access can prevent a scan. Remote tests use fixture HTTP responses; they do not prove live GitHub availability.
- Ingestion is limited to 12,000 tree entries, 800 candidate files, 128 KiB per blob, 8 MiB cumulative blob bytes, 4 MiB of tree metadata, 12,000 directives, a 45-second async deadline, and (locally) 30,000 stored objects and 512 MiB of inspected object-store files. Oversized individual blobs are skipped with a warning; exceeding scan-wide limits fails closed. The result never includes source bodies, arbitrary dependency URIs, YAML values, provider diagnostics, or the local checkout path.
- Only selected committed `pubspec.yaml` and `.dart` files are read. Hidden or unsafe paths, symlinks/submodules, known credential and generated filenames, vendored/build folders, binary/non-UTF-8 blobs and common secret patterns are excluded or skipped. The secret scan is heuristic, not DLP: source bytes may be read into memory to detect patterns, and novel or encoded secrets cannot be identified reliably. Do not approve repositories containing sensitive committed data. No repository content is used as instructions, run, or sent to Gemini/Tirion; Dart dependencies are not fetched.
- Package detection uses YAML manifests and Dart files in `lib`, `bin`, `test`, `integration_test`, or `tool`. Paths under `lib/features/<feature>/` are classified by layer folder; top-level `lib/core`, `lib/shared` and `lib/infrastructure` are also recognized. `shared` in the API means shared infrastructure. Unknown paths remain unclassified; this is not a conformance check.
- The Dart mapper is lexical, not a compiler or semantic analyzer. It reads the leading directives, skips comments, and recognizes string URIs in `import`, `export`, `part`, and `part of`, including conditional alternatives as possible edges. It resolves relative and local `package:` references only to scanned files. SDK and external package references are not file edges. It reports unresolved or partial directives; annotated blocks, interpolated/escaped URIs and named `part of` are not fully resolved. The fixture under `tests/fixtures/flutter_shop` exercises two features with BLoCs, repositories, use cases, and cross-feature references; its Dart code is not executed by the scan.

For rule findings, scoring, and policy-controlled review of these same immutable snapshots, see [Step 6 Architecture Intelligence](architecture-intelligence.md).

Docker Tirion config validation and sandbox doctor are outstanding. This ingestion path does not use either component. Production repository writes, automatic refactoring, PR creation, scheduling and the UI are out of scope.
