# Agent API

[Back to documentation](index.md)

The dashboard exposes a local-first API for discovering reports and resolving them into paths that [`playwright-traces-reader`](https://www.npmjs.com/package/@andrii_kremlovskyi/playwright-traces-reader) can analyze.

## Report discovery

### `GET /api/agent/reports/search`

Searches the persisted report index and returns descriptors with an opaque `reportRef` and a stable per-instance `uuid`. References are path-based and may change after a rename/archive; UUIDs survive those moves. Each descriptor contains `analysisFiles` (available final-analysis run names) and `analysisIssues` (unavailable/conflicting registered finals).

Parameters: `query` (case-insensitive metadata tokens, all required), `scope=current|archive`, `rangeStart`,
`rangeEnd`, `selectedDates` (comma-separated dates), and `limit`. Dates use UTC
catalog creation dates, not necessarily execution dates. Omit `limit` for
history searches: `totalCount` counts returned descriptors only. Search does
not scan disk or refresh the index.

Dates are filtered with `rangeStart`, `rangeEnd` and `selectedDates`, not by
including a date in `query`. Unknown `/api` endpoints return a JSON HTTP 404.

The array shape is unchanged. Reconciled reports have at most one retained analysis; legacy duplicates stay accessible until their removal is explicitly confirmed in **Report Info**. Upgrade does not remove single existing analyses or change their links.

`analysisFiles` and vault endpoints expose final notes only. A grouped-only archive
is retained under `analysis/<reportUuid>/<runName>/grouped-analysis.md` and is accessible through
the dashboard's Info dialog, not these final-note APIs. Report creation dates remain
the original catalog dates across rename/archive; filesystem identity tracking is separate.

### `GET /api/agent/reports/prepare?reportRef=...`

Resolves a selected report descriptor into local analysis-ready values such as the report root and `data/` directory.

Treat `reportRef` as opaque. Do not construct report filesystem paths from it.

### Label a newly placed report

For new CI downloads, the skill creates a `playwright-report_<epoch-milliseconds>`
folder under Current Reports and keeps workflow identifiers in metadata.
After extraction finishes, `GET /api/reports` rescans the configured directories.
Match the known destination folder name exactly against `current[].id`; check
scan warnings before writing. `POST /api/report-metadata` accepts `reportId`,
`reportUuid`, `reportPath` (the matched entry's `id`, `uuid`, `path`) and the
full `metadata` string. This replaces metadata rather than appending labels.
Verify the same UUID and saved text via `GET /api/agent/reports/search?scope=current`.

## Find failure-analysis output

Call `GET /api/report-info?reportId=...` with the search descriptor's `id` and
verify the returned `reportUuid` against its `uuid`. Use `runs[]`, **not**
`analysisFiles` or the vault list, to discover output even when no final exists.
Each entry identifies `runName`, `runDir`/`runDirExists`,
`groupedAnalysisFile`/`groupedAnalysisExists`, and `analysisFile`/`analysisFileExists`
(the final). Inspect `analysisInventory.needsReview` and `issues`; do not guess
between conflicting artifacts. A retained Markdown file can outlive its run directory.

In a live bundle, `grouped-analysis.md` groups issues across this run's failed
attempts; `final-analysis.md` is an optional, separately authored assessment.
Use `index.json` to locate per-attempt evidence, and `analysis-result.json` for
status and coverage. See [analysis directory layout](failure-analysis.md#analysis-directory-layout).

## Launch Analyze Failures

For an explicit request on a current report approved for Copilot processing,
use the same `POST /api/failures` as the dashboard. Send JSON
`{ "reportPath": "<descriptor.dashboardPath>", "reportUuid": "<descriptor.uuid>" }`.
This is a long-running **mutation**, not a status probe. It can send unredacted
test evidence to Copilot. The response includes `status`, `success`, `runDir`,
`analysisResult`, `coverage` and `warnings`; HTTP 200 alone does not imply
complete analysis. After completion look up the run in Report Info. A failed
request can still leave registered diagnostic output; do not retry blindly.

On `409 ANALYSIS_REPLACEMENT_REQUIRED`, show the affected inventory paths.
Only after explicit approval of permanent deletion, add `replaceRunId` from
the response's `runId` and `analysisVersion` from `inventory.version`. Do not
reuse approval for a changed inventory. Busy, identity, review, recovery and
Copilot configuration errors must be resolved, not bypassed.

## Final-note access and import

- `GET /api/agent/vault/list` lists registered finals with `reportId`, `reportUuid`, `runName`, compatibility `filename`, `mtime`, and scoped raw `url`; review its `issues` too.
- `GET /api/analysis-run/final?reportId=...&runName=...` returns raw Markdown.
- `GET /final-analysis?reportId=...&runName=...` opens the rendered editor.
- `PUT /api/analysis-run/final?reportId=...&runName=...` creates/updates the final. Send `content` and, for an existing file, `expectedVersion` (SHA-256 of current UTF-8 content). Final writes are atomic and JSON bodies are bounded to 16 MiB.
- `/api/agent/vault/:filename`, `/api/vault/:filename/raw`, `/vault/:filename` and the legacy PUT alias work only for an unambiguous registered run. They never create arbitrary vault files.
- `POST /api/analysis/reconcile` with `reportId` and `reportUuid` detects externally written finals and copies unambiguous legacy notes without modifying originals.
- `GET /api/analysis/legacy` lists old configured-vault Markdown for explicit review.
- `POST /api/analysis/import/preview`: `{reportId, reportUuid, sourcePath}`; `sourcePath` is an absolute **hub-local analysis output directory or `.zip` file**. Supply the run contents at the root or in one immediate run folder. Returns the resolved `source` (the original ZIP path for archives), `runName`, `verified`, provenance, artifacts, warnings, source `version`, destination and current `inventory`.
- `POST /api/analysis/import`: the same identity/path plus `sourceVersion`, `analysisVersion`, optional `replaceRunId`, and `confirmUnverified`. Use versions from preview; replacement requires explicit approval.
- `GET /api/analysis/import/recovery?reportId=...` lists interrupted transactions.
- `POST /api/analysis/import/recover`: `{reportId, reportUuid, transaction}`; explicitly restores pre-commit storage or finishes committed cleanup.

Pass the preview's `source` as `sourcePath`, `version` as `sourceVersion` and
`inventory.version` as `analysisVersion`. Preview does not register or replace
anything. Commit copies into the selected current report's managed storage;
neither input format is modified and no AI calls are made. This is a path API,
not a client file upload. See [import layout and limits](failure-analysis.md#import-a-downloaded-analysis).
Do not invoke mutation endpoints without user approval.

## Installed skill

Build this checkout and run `node dist/cli.js init-skills`, or use
`npx playwright-reports init-skills` where this package is installed. With no
target, the destination is `~/.copilot/skills/playwright-reports/SKILL.md` (under
`$COPILOT_HOME/skills` if `COPILOT_HOME` is set). An explicit project directory,
including `.`, still targets its `.github/skills/playwright-reports/SKILL.md`.
An existing file is skipped; `--force` replaces only that skill file.
The default JSON response is `{ schemaVersion: 1, command: "init-skills", skills }`,
with one entry containing `name`, absolute `skillPath`, and `status` (`installed`
or `skipped`). `--format text` is also supported.

The [packaged skill](../templates/skills/playwright-reports/SKILL.md) covers
discovery, local preparation, failure-analysis output and explicitly requested
generation or import, historical timing comparisons and exact-attempt trace resolution.
Use `/playwright-reports` for what used to
be `/analyze-playwright-trends`. The installer does not migrate or delete prior
project copies, or install the separate project-level trace reader skill.

The merged skill uses the HTTP API with `curl --fail-with-body --silent --show-error`.
Use the supplied base URL, `PLAYWRIGHT_REPORTS_BASE_URL`, or the local default
`http://127.0.0.1:9333`. The hub must already be running. Local analysis paths
must be consumed on the hub machine.

## Trends And Exact Attempts

### `POST /api/trends`

This is a read-only query. Send `{ "reportUuids": ["<returned uuid>"], "testQuery": "test title fragment" }`.
It accepts at most 500 UUIDs per request and a literal case-insensitive leaf-title
substring of 1-256 characters. Larger inventories require explicit batches;
each response returns all matches with no pagination. It does not run trace
parsing, spawn jobs, extract archives, or update the catalog.

The schemaVersion 2 response contains `reports` (UUID, content `version`,
timestamp/provenance and optional `issue`) and `candidates` (exact testId,
project/source identity, repeat, outcome and attempts). Attempt `index` is the
result-array position; `retry` is recorded Playwright retry metadata. They are
not interchangeable. Durations are milliseconds. `passed` uses the last actually
passed attempt; `total` sums all attempts, or null when all were skipped.

Review candidate identity before merging reports. Keep different projects,
parameters and repeats separate. Unavailable reports and missing tests are
gaps, not zeroes. Catalog dates and test execution timestamps can differ.

### `GET /api/agent/trends/reports/:uuid/attempt`

Required query parameters: `testId`, `version` (the SHA-256 from the trend
preview), `run` (the exact attempt `index`, including an explicit `0`).

```bash
curl --fail-with-body --silent --show-error --get 'http://127.0.0.1:9333/api/agent/trends/reports/<uuid>/attempt' --data-urlencode 'testId=<testId>' --data-urlencode 'version=<version>' --data-urlencode 'run=0'
```

The schemaVersion 1 response has:

- `command: "resolve-trend-attempt"`, `report`, `observation`, `attempt`.
- `analysisTarget: { reportRootPath, reportDataPath }` for reader CLI input.
- `reportUrl` for the corresponding HTML report test/retry.
- `traces: [{ attachmentPath, tracePath, issue }]`. All trace attachments for
  this exact attempt are returned; available ZIPs or extracted directories
  resolve to absolute paths. An unavailable attachment has `tracePath: null`.
- `traceAvailability`: `available`, `not-recorded` (no trace attachments), or
  `missing` (at least one attachment is missing).

The resolver rejects unsafe paths and symbolic links and checks folder identity,
HTML version, and test/attempt existence. Renames and archive moves retain UUID
resolution. Stale/replaced reports return 409; missing reports/tests/attempts
return 404; invalid input/unsafe paths return 400; unsupported report data returns 422. Responses are not cached. Requery on 409 rather than selecting a different
attempt. It never extracts or writes artifacts.

Feed returned trace paths to `playwright-traces-reader digest`, writing outside
the source report. Use the returned digest manifest location. Trace parsing and
screen attribution remain reader responsibilities. No statistical onset or
screen attribution is claimed by this endpoint: those need comparable history
and trace evidence. A single report cannot establish regression onset.

## Hand off a report to the trace reader

1. Use the [reports skill](#installed-skill) or the [search and prepare endpoints](#report-discovery) to obtain the selected report's local `reportRootPath`.
2. On the machine that owns that path, run `npx playwright-traces-reader failures "$reportRootPath" ./trace-analysis` for report-wide triage, or `npx playwright-traces-reader find-traces "$reportRootPath" "test name"` to locate one test's traces. Keep the output directory outside the source report.
3. For an existing final analysis note, use the [final-note API](#final-note-access-and-import), not the trace reader.

## Responsibility boundary

`playwright-reports` owns report inventory, metadata and date search, and local path resolution. It does not parse traces or reimplement summary, network, DOM, or failure-analysis commands.

Dashboard-generated manual digests share a report-owned `tmp/digests-<reportUuid>/` directory. Agents consuming those paths must not remove that directory as scratch cleanup. Standalone CLI output remains caller-owned and is not subject to dashboard retention.

`playwright-traces-reader` owns trace parsing and higher-level analysis. A future remote-storage implementation can materialize the report behind the same prepare step without changing the parser's contract.

## Verification

`npm test` builds both targets and runs the API, installer, identity, retry,
baseline, stale-source and unsafe-path regression tests in isolated storage.
For the skill alone, run `npm run build && node --test tests/skills.test.js tests/report-trends.test.js`.
The synthetic fixtures include current and archived reports, final notes and
retries; neither a real hub nor a real report is needed.
To exercise every documented trace-skill command on a supplied real report:

```bash
PW_REPORTS_SKILL_REPORT=/absolute/path/to/report \
PW_REPORTS_READER_CLI=/absolute/path/to/playwright-traces-reader/dist/cli.js \
node --test tests/skills.test.js
```

Build both projects first. `PW_REPORTS_READER_CLI` is optional; by default the
test uses the installed reader dependency. The report must include passed and
failed attempts with traces, network, DOM, screenshots and attachments. Outputs
go to temporary storage and are removed. A before/after fingerprint checks file
contents and modification metadata across the source report. This verifies
tool contracts, not the accuracy of an arbitrary agent's final interpretation.
