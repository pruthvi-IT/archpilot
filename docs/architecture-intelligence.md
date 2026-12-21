# Step 6: Architecture Intelligence for Flutter and Dart

ArchPilot checks an immutable Git snapshot against an operator-owned architecture policy. **Confirmed** means an observable structural fact matched a rule under that policy. **Advisory** means a heuristic matched and a person should review it; it is not a proven defect. Neither category makes a claim about who or what wrote the code. Step 6 does not collect independent authorship/provenance evidence and does not attribute findings to AI.

## Scan an approved real repository

1. Obtain approval to read the repository and summarize its committed source locally. Follow the [Step 5 approval and startup instructions](repository-ingestion.md) for an exact public GitHub slug or an absolute local Git root. Use a trusted local Git executable for local scans. Do not approve secret-bearing commits. No examples here authorize scanning a third-party repository.
2. Before starting the backend, optionally load a **reviewed operator file outside the target checkout** into `ARCHPILOT_ARCHITECTURE_POLICIES`. The backend does not discover policies in the scanned project and will reject policies keyed to unapproved aliases. Set the variable in the same terminal as the Step 5 environment values, before `npm.cmd run backend`:

   ```powershell
   $policyFile = Read-Host 'Absolute path to the reviewed operator policy JSON'
   $env:ARCHPILOT_ARCHITECTURE_POLICIES = Get-Content -Raw -LiteralPath $policyFile
   npm.cmd run backend
   ```

3. In another terminal, request the scan. Prefer a full lowercase SHA; if a branch is supplied, record the resolved SHA returned in the receipt. Adjust the port or alias if configured.

   ```powershell
   $base = 'http://127.0.0.1:3000'
   $revision = Read-Host 'Reviewed full commit SHA or explicit branch'
   $body = @{ repository = 'shop'; revision = $revision } | ConvertTo-Json -Compress
   $receipt = Invoke-RestMethod -Method Post -Uri "$base/repository-scans" -ContentType 'application/json' -Body $body
   $url = "$base/repository-scans/$($receipt.scanId)"
   $inventory = Invoke-RestMethod $url
   $findingsReport = Invoke-RestMethod "$url/findings"
   $health = Invoke-RestMethod "$url/health"
   $health | ConvertTo-Json -Depth 8
   $findingsReport.findings | Where-Object category -eq 'confirmed' | ConvertTo-Json -Depth 10
   $findingsReport.findings | Where-Object category -eq 'advisory' | ConvertTo-Json -Depth 10
   ```

4. Verify that the returned commit matches the reviewed revision. For a confirmed finding, open the cited path and inclusive source lines **at that SHA**, follow any listed dependency edges, and check the intended policy before filing a defect. Conditional edges are potential platform edges, not proof of runtime reachability. For an advisory, review the context: equivalent-looking token bodies can implement unrelated concerns; widget arithmetic may be layout or animation; forwarding may provide a useful seam. Quarantine incomplete results from clean-scan or release claims.

`GET /repository-scans/:scanId` retains its Step 5 inventory shape. The two new GETs return the same scan ID and commit with the policy digest. `/findings` includes severity counts separated into `confirmed` and `advisory`, every retained finding, and a truncation flag. `/health` returns the same severity counts, coverage/completeness, score inputs and warnings. They use the same loopback-only non-browser controls and retention as Step 5: at most eight in-memory scan results; restarting loses them. Treat reports as internal: repository-relative paths, dependency names and line numbers are still metadata about the approved project.

### Compare two commits

Save the two `/findings` responses as `$older` and `$newer` in the same PowerShell session and check both health responses for gaps. Compare only within the same repository, using the same policy digest and engine version.

```powershell
if ($older.policyId -ne $newer.policyId) { throw 'Scan both commits under the same policy' }
$oldKeys = @{}
$newKeys = @{}
$older.findings | ForEach-Object { $oldKeys[$_.fingerprint] = $_ }
$newer.findings | ForEach-Object { $newKeys[$_.fingerprint] = $_ }
$added = @($newer.findings | Where-Object { -not $oldKeys.ContainsKey($_.fingerprint) })
$noLongerObserved = @($older.findings | Where-Object { -not $newKeys.ContainsKey($_.fingerprint) })
```

A finding's SHA-256 fingerprint is derived from a versioned rule/evidence identity, not its line numbers, policy severity, commit SHA or scan time. A direct edge uses its path, dependency kind and target; a declaration uses its path and lexical name/scope; a cycle uses its component members. An identical finding can survive line shifts and retain its fingerprint with a new commit SHA. Renames, dependency changes, component membership changes and future identity-version changes can produce new fingerprints. A finding absent from an incomplete scan is **not known resolved**. Multiple matches under one identifier are deduplicated; the rule and evidence determine what to compare. Check current ranges and evidence rather than relying on fingerprint equality alone.

## Policy reference

The optional environment value is one JSON object keyed by approved repository alias (maximum 32 KiB of configuration text). Unknown keys and invalid settings fail startup. Every field below is optional; with no policy, built-in defaults apply. Rules cannot be reclassified as confirmed or advisory. Severity is one of `info`, `low`, `medium`, `high`, `critical`. Confidence is an operator-calibrated indicator, not a probability; confirmed values are in `[0, 1]` and advisory values may not exceed `0.79`.

```json
{
  "shop": {
    "classification": [
      { "path": "lib/main.dart", "layer": "core", "role": "composition" },
      { "path": "lib/checkout/ui", "layer": "presentation", "feature": "checkout" },
      { "path": "lib/adapters/disk.dart", "layer": "data", "role": "persistence" }
    ],
    "allowedLayers": { "presentation": ["presentation", "domain", "core", "shared"] },
    "featureAllowances": [
      { "from": "lib/features/cart", "to": "lib/features/catalog/domain/product.dart", "reason": "Approved public value type" }
    ],
    "domainBoundaries": [
      { "from": "lib/checkout/ui", "to": "lib/domain/internal", "reason": "Use a public domain entry point" }
    ],
    "exceptions": [
      { "rule": "AP011", "from": "lib/checkout/ui/embedded.dart", "to": "package:http", "reason": "Reviewed embedded integration" }
    ],
    "exclusions": [
      { "path": "lib/legacy_demo", "reason": "Retired demo; reviewed separately" }
    ],
    "thresholds": { "fanOut": 10, "widgetLines": 130, "businessBranches": 3 },
    "rules": { "AP005": { "severity": "high" }, "AP102": { "confidence": 0.5 }, "AP103": { "enabled": false } }
  }
}
```

- Path selectors match exact repository-relative paths or directory prefixes on a `/` segment boundary, case-sensitively. They are not globs. In a monorepo include the package directory in the selector. Feature identity includes the owning Dart package root. World-readable GitHub and local sources are handled by the existing Step 5 ingestion rules.
- `classification` overrides layer, feature, and/or role on matching paths; more-specific prefixes override fields they set. Defaults use Step 5's layer layout. Roles: `composition` (exempts AP001/AP002/AP006 only), `repositoryImplementation`, `networking`, `persistence`. Role overrides are assertions from policy; they are not inferred provenance. Step 5's reported classification is not changed by these overrides.
- `allowedLayers` replaces the allowed destination list for each specified source layer. Defaults: presentation → presentation/domain/core/shared; domain → domain/core; data → data/domain/core/shared; shared → shared/core; core → core. Unclassified files do not receive layer matrix checks and are counted separately as missing classification evidence.
- `domainBoundaries` adds specifically forbidden presentation-to-path pairs to the default presentation→data boundary. `featureAllowances` permits cross-feature pairs for AP005 only; it does not remove real edges from cycle analysis or permit violations of other rules.
- `exceptions` requires a rationale for a specific rule and source; add `to` to narrow a dependency exception (exact/prefix path, `package:name`, or `dart:library`). For cycle and fan-out rules exceptions filter contributing relationships before computing the result. `exclusions` removes matching files and incident edges from Step 6 only; Step 5 ingestion/secret filters and the inventory still apply. Reasons are operator-owned and not returned by the API. Keep them in the reviewed policy record.
- Optional `infrastructurePackages` replaces the built-in package list: `cloud_firestore`, `dio`, `drift`, `flutter_secure_storage`, `hive`, `http`, `isar`, `shared_preferences`, `sqflite`. This is policy evidence about a direct import, not a statement about which symbols are used. By default, local files in `network`/`networking` or `persistence`/`storage` directories in data/core/shared are treated as implementation paths only when a concrete class is recognized; override conventions for your project.
- Thresholds accept positive integers up to 10,000 (`duplicateTokens` has minimum 12). Defaults: `fanOut` 12; `classLines` 220, `functionLines` 70, `widgetLines` 150; `duplicateTokens` 30; `businessBranches` 2; `widgetConstructors` 12 and `widgetBranches` 3. Rule settings may override `severity`, `confidence`, and `enabled`. There is no request-supplied policy, source path or tool execution.

## Rule evidence

| ID | Category | What matches |
| --- | --- | --- |
| AP001 | Confirmed | A resolved direct import/export not allowed by the layer matrix. |
| AP002 | Confirmed | A presentation import/export to data or a protected policy path. |
| AP003 | Confirmed | A file cycle over unconditional resolved imports/exports. One closed witness path per strongly connected component, including direct self-imports. |
| AP004 | Confirmed | The equivalent feature-graph cycle. The witness is a sequence of file edges between features, not necessarily a file cycle. |
| AP005 | Confirmed | A direct import/export between distinct known features without an allowance. |
| AP006 | Confirmed | Domain or presentation imports/exports a repository implementation path: an explicit role, or a data file with a concrete class declaring `implements …Repository`. This is an import of the file, not proof of use of all its types. |
| AP007 | Confirmed | Distinct unconditional direct targets exceed the limit. Local file, SDK library, and external package targets count once each; `part` relations do not count. The response includes the first 24 relationships and the full count. |
| AP008–AP010 | Confirmed | The inclusive physical declaration span exceeds the class, function/method, or widget threshold. The range excludes metadata preceding the declaration and includes blanks/comments inside it. Widgets use their own threshold in place of the general class threshold. |
| AP011 | Confirmed | A file with a recognized Flutter-style widget directly imports a networking/persistence path or configured infrastructure package. |
| AP101 | Advisory | Nontrivial matching lexical bodies across different files, including a branch/loop token. Names and string spellings inside the compared bodies are preserved for matching, but never returned. Related file/range is included. No fuzzy/semantic clone detection. |
| AP102 | Advisory | A recognized widget's method combines arithmetic with at least `businessBranches` occurrences of `if`, `switch`, `for` or `while` followed by `(`. |
| AP103 | Advisory | A concrete non-widget class with one member that is an expression-bodied forward to another receiver. |
| AP104 | Advisory | A recognized widget's `build` method meets both the constructor-shaped call and branch thresholds. This is not a measured Flutter render tree. |

All findings include the rule ID, stable fingerprint, immutable commit, repo-relative path, accurate 1-based line range of the observed directive/declaration, severity, confidence, impact, recommendation, and evidence. A relationship can be a local file, reviewed external package name, or SDK library. Pure source-pattern and size findings have no required dependency relationship and can have an empty list. Duplicate candidates cite the peer path and range separately. Relationship evidence distinguishes conditional declarations from unconditional ones. Conditional declarations can match direct policy rules, but do not contribute to cycle or fan-out rules. Reciprocal `part`/`part of` is library membership, not an import cycle.

## Health and incomplete scans

`archpilot-health-v1`: count **confirmed** findings by severity, then multiply by `info=1`, `low=2`, `medium=4`, `high=8`, and `critical=16` and add to obtain `points`. Given `N = analyzedFiles`, the observed score is `max(0, 100 − round(10 × points / N))` when `N > 0`, otherwise `null`. Findings about different rule constraints can both count for one edge. Advisories and confidence do not change the score. It is a density indicator under this policy, not a quality certification; only compare revisions under comparable scope and policy.

`score` is `null` when `status` is `incomplete`. `observedScore` then describes only evidence seen and can be 100 even with missing data; it must not be treated as a pass. Incomplete reasons cover zero inspected files, Step 5 warnings (including redacted, skipped, and unresolved source), unclassified analyzed files, recognized lexical/declaration gaps, disabled structural checks when none are left, and truncation. Step 6 covers mapped `lib/` and `bin/` sources; other source folders, operator exclusions, disabled rules and conditional relationship counts are explicit scope information. `complete` means no *reported* gaps for the configured scope, not full Dart semantic coverage. Findings are capped at 4,000 per scan, duplicate observations at 12,000; summaries and scores from truncated scans only reflect retained evidence. If alias policy or scope changes, do not interpret health differences as code changes without review.

## Parsing choice and security boundaries

The scanner reuses Step 5's resolved file dependencies, adding line locations and safe SDK/package identities to the evidence in the same snapshot pass. Its bounded lexical declaration reader skips comments and treats supported strings as opaque. It pairs braces and recognizes common class, function, method and getter forms, including common generic methods; constructors, nested/local functions, type resolution and arbitrary Dart syntax are not measured as functions. Widget recognition uses direct base names with known Flutter, Riverpod or Hooks imports, simple prefixes and `show`/`hide` checks; it does not resolve widget inheritance through intermediaries, re-exports, conditional Flutter imports or part files. Default implementation classification is a structural convention, not a semantic type analysis. Dynamic calls, import use sites, transitive barrel traversal, runtime activation, package resolution beyond Step 5 and semantic/data-flow equivalence are out of scope. Interpolated strings, unknown body forms, malformed delimiters or exceeding 16,000 tokens can yield partial declaration evidence. Some valid syntax will be missed without a full grammar; this scanner does not validate that the code compiles.

Dart's analyzer exposes a syntax-only [`parseString`](https://pub.dev/documentation/analyzer/latest/dart_analysis_utilities/) that accepts source text and a language feature set. The documented [`ParseStringResult`](https://pub.dev/documentation/analyzer/latest/dart_analysis_results/ParseStringResult-class.html) includes an unresolved AST, line information and scan/parse diagnostics without an analysis session. That is a good next step for accurate declaration boundaries, Dart-version-aware syntax, interpolation and distinguishing declarations from ordinary expressions; it would not independently resolve symbols, inheritance, widget behavior or implementation types. A later integration should use a pinned, scanner-owned analyzer helper with no network, repository mounts/configuration, plugins, `pub get`, or target execution; pipe only approved snapshot text through a bounded local protocol and return only validated facts. A full resolver would additionally need a vetted, isolated dependency model. Step 6 does not install a Dart runtime, load an analyzer dependency, or run `dart analyze` or Flutter. The syntax-only option was evaluated from its API contract, not benchmarked on a live repository.

The existing secret and generated-file filters remain in effect, but are not DLP. The scanner never emits source bodies or provider prompts, writes to the target, sends source to a model, runs Tirion, executes Dart code, or proposes/applies an automated patch. Local snapshot reads and existing read-only public GitHub requests are the only target access. No app behavior authorizes uploading reports or modifying repositories.
