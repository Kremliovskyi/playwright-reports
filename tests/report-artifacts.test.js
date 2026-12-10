const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  analysisInventory,
  removeAnalysisArtifacts,
  preserveArchiveAnalyses,
} = require("../dist/report-artifacts");
const {
  traceIdentity,
  publishDigest,
  reportArtifactRoot,
} = require("../dist/report-artifacts");
const { moveLegacyDigest } = require("../dist/report-artifacts");

function fixture(context) {
  const root = fs.mkdtempSync(path.join(__dirname, ".artifacts-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const roots = {
    currentPath: path.join(root, "current"),
    archivePath: path.join(root, "archive"),
    vaultPath: path.join(root, "vault"),
  };
  function run(
    name,
    { archived = false, output = !archived, note = true } = {},
  ) {
    const runDir = output ? path.join(roots.currentPath, "tmp", name) : "";
    if (output) {
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(
        path.join(runDir, "grouped-analysis.md"),
        `Grouped ${name}`,
      );
    }
    const noteRoot = output
      ? runDir
      : path.join(
          archived ? roots.archivePath : roots.currentPath,
          "analysis",
          "report-uuid",
          name,
        );
    if (note) {
      fs.mkdirSync(noteRoot, { recursive: true });
      fs.writeFileSync(
        path.join(noteRoot, "final-analysis.md"),
        `Saved ${name}`,
      );
    }
    return {
      id: name,
      reportId: "report-uuid",
      runName: name,
      runDir,
      createdAt: "2026-09-18",
      finalAnalysisPath: note ? path.join(noteRoot, "final-analysis.md") : "",
      groupedAnalysisPath: "",
      importedAt: "",
      storageVersion: 1,
    };
  }
  return { root, roots, run };
}

for (const archived of [false, true]) {
  test(`single ${archived ? "archived" : "current"} analysis inspection preserves files and metadata`, (context) => {
    const { roots, run } = fixture(context);
    const record = run("existing", { archived });
    const before = structuredClone(record);
    const first = analysisInventory(roots, [record]);
    for (let iteration = 0; iteration < 3; iteration++) {
      assert.deepEqual(analysisInventory(roots, [record]), first);
      assert.equal(first.needsReview, false);
      assert.equal(first.duplicated, false);
      assert.deepEqual(record, before);
    }
    for (const note of first.entries[0].notes)
      assert.equal(fs.readFileSync(note.path, "utf8"), "Saved existing");
  });
}

test("duplicate detection preserves history until exact confirmation", (context) => {
  const { roots, run } = fixture(context);
  const records = [run("older"), run("newer")];
  const inventory = analysisInventory(roots, records);
  assert.equal(inventory.duplicated, true);
  assert.ok(fs.existsSync(records[0].runDir));
  assert.throws(
    () => removeAnalysisArtifacts(roots, records, "stale", "older"),
    /changed/,
  );
  assert.ok(fs.existsSync(records[1].runDir));
  assert.deepEqual(
    removeAnalysisArtifacts(roots, records, inventory.version, "older"),
    ["newer"],
  );
  assert.ok(fs.existsSync(records[0].runDir));
  assert.equal(fs.existsSync(records[1].runDir), false);
  assert.equal(
    fs.readFileSync(records[0].finalAnalysisPath, "utf8"),
    "Saved older",
  );
});

test("duplicate cleanup never deletes the only note or only output", (context) => {
  const { roots, run } = fixture(context);
  const records = [run("complete"), run("output-only", { note: false })];
  const inventory = analysisInventory(roots, records);
  assert.match(inventory.choices[1].blockedReason, /every saved analysis/);
  assert.throws(
    () =>
      removeAnalysisArtifacts(roots, records, inventory.version, "output-only"),
    /every saved analysis/,
  );
  assert.ok(fs.existsSync(records[0].runDir));
});

test("complementary and repeated records are review-only, not duplicate deletion candidates", (context) => {
  const { roots, run } = fixture(context);
  const output = run("output", { note: false });
  const note = run("note", { output: false });
  for (const records of [
    [output, note],
    [output, { ...output, id: "reference" }],
  ]) {
    const inventory = analysisInventory(roots, records);
    assert.equal(inventory.duplicated, false);
    assert.equal(inventory.needsReview, true);
    assert.ok(inventory.choices.every((choice) => choice.blockedReason));
  }
});

test("unsafe and shared artifact paths cannot be removed", (context) => {
  const { root, roots, run } = fixture(context);
  const original = run("owned");
  const inventory = analysisInventory(roots, [original]);
  assert.throws(
    () =>
      removeAnalysisArtifacts(roots, [original], inventory.version, undefined, [
        { ...original, id: "other", reportId: "other-report" },
      ]),
    /Another analysis/,
  );
  const unsafe = { ...original, runDir: root };
  if (process.platform === "win32") {
    assert.throws(
      () =>
        removeAnalysisArtifacts(
          roots,
          [original],
          inventory.version,
          undefined,
          [
            {
              ...original,
              reportId: "other-report",
              runDir: original.runDir.toUpperCase(),
              finalAnalysisPath: original.finalAnalysisPath.toUpperCase(),
            },
          ],
        ),
      /Another analysis/,
    );
  }
  assert.equal(analysisInventory(roots, [unsafe]).needsReview, true);
  const link = path.join(roots.currentPath, "tmp", "link");
  fs.symlinkSync(
    original.runDir,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.match(
    analysisInventory(roots, [{ ...original, runDir: link }]).issues.join(" "),
    /Symbolic links/,
  );
  assert.ok(fs.existsSync(original.runDir));
});

test("confirmed replacement deletes analysis but not manual digests", (context) => {
  const { roots, run } = fixture(context);
  const record = run("analysis");
  const digest = path.join(roots.currentPath, "tmp", "digests-report", "trace");
  fs.mkdirSync(digest, { recursive: true });
  const inventory = analysisInventory(roots, [record]);
  removeAnalysisArtifacts(roots, [record], inventory.version);
  assert.ok(fs.existsSync(digest));
  assert.equal(fs.existsSync(record.runDir), false);
});

test("canonical and legacy sibling notes participate in archive and duplicate protection", (context) => {
  for (const canonical of [true, false]) {
    const { roots, run } = fixture(context);
    roots.vaultPath = "";
    const record = run(
      canonical ? "run-2026-11-06T15-04-05-123Z-abc123" : "run-Gq4ZTU",
      { note: false },
    );
    if (canonical) {
      const parent = reportArtifactRoot(
        roots.currentPath,
        record.reportId,
        "analysis",
      );
      fs.mkdirSync(parent, { recursive: true });
      const destination = path.join(parent, record.runName);
      fs.renameSync(record.runDir, destination);
      record.runDir = destination;
    }
    const note = path.join(path.dirname(record.runDir), record.runName + ".md");
    record.storageVersion = 0;
    fs.writeFileSync(note, "Retain this comparison");
    const inventory = analysisInventory(roots, [record]);
    assert.deepEqual(
      inventory.entries[0].notes.map((entry) => entry.path),
      [note],
    );
    const preserved = preserveArchiveAnalyses(roots, [record], []);
    const archived = path.join(
      roots.archivePath,
      "analysis",
      record.reportId,
      record.runName,
      "final-analysis.md",
    );
    assert.equal(preserved.artifacts[0].kind, "final");
    assert.equal(fs.readFileSync(archived, "utf8"), "Retain this comparison");
    assert.equal(fs.readFileSync(note, "utf8"), "Retain this comparison");
    assert.throws(
      () => preserveArchiveAnalyses(roots, [record], []),
      /Multiple final notes/,
    );
    preserved.rollback();
    assert.throws(
      () =>
        removeAnalysisArtifacts(
          roots,
          [record],
          analysisInventory(roots, [record]).version,
        ),
      /Migrate legacy/,
    );
    record.finalAnalysisPath = path.join(record.runDir, "final-analysis.md");
    fs.copyFileSync(note, record.finalAnalysisPath);
    record.storageVersion = 1;
    removeAnalysisArtifacts(
      roots,
      [record],
      analysisInventory(roots, [record]).version,
    );
    assert.equal(fs.existsSync(note), true);
  }
});

test("digest replacement isolates traces, removes stale files and rolls back persistence failures", (context) => {
  const { root, roots } = fixture(context);
  const report = path.join(root, "report");
  const firstKey = traceIdentity(
    report,
    path.join(report, "data", "first.zip"),
  );
  const secondKey = traceIdentity(
    report,
    path.join(report, "data", "second.zip"),
  );
  assert.equal(
    firstKey,
    traceIdentity(report, path.join(report, "data", "first")),
  );
  assert.notEqual(firstKey, secondKey);
  assert.throws(
    () => traceIdentity(report, path.join(root, "other.zip")),
    /outside/,
  );
  const digestRoot = reportArtifactRoot(
    roots.currentPath,
    "report-uuid",
    "digests",
  );
  function staged(content, extra = false) {
    fs.mkdirSync(digestRoot, { recursive: true });
    const stagedDir = fs.mkdtempSync(path.join(digestRoot, ".staging-"));
    fs.writeFileSync(path.join(stagedDir, "digest.json"), content);
    if (extra) fs.writeFileSync(path.join(stagedDir, "old-body.ndjson"), "old");
    return stagedDir;
  }
  const first = publishDigest(
    digestRoot,
    firstKey,
    staged("first", true),
    () => {},
  );
  const second = publishDigest(
    digestRoot,
    secondKey,
    staged("second"),
    () => {},
  );
  assert.throws(
    () =>
      publishDigest(digestRoot, firstKey, staged("failed"), () => {
        throw new Error("DB unavailable");
      }),
    /DB unavailable/,
  );
  assert.equal(
    fs.readFileSync(path.join(first, "digest.json"), "utf8"),
    "first",
  );
  publishDigest(digestRoot, firstKey, staged("refreshed"), () => {});
  assert.equal(fs.existsSync(path.join(first, "old-body.ndjson")), false);
  assert.equal(
    fs.readFileSync(path.join(second, "digest.json"), "utf8"),
    "second",
  );
});

test("database upgrade preserves legacy analyses and guards new writes", (context) => {
  const { root, roots, run } = fixture(context);
  const databasePath = path.join(root, "isolated.db");
  const Database = require("better-sqlite3");
  const database = new Database(databasePath);
  database.exec(`
    CREATE TABLE reports (id TEXT PRIMARY KEY, uuid TEXT NOT NULL, dateCreated TEXT NOT NULL,
      metadata TEXT NOT NULL, reportPath TEXT NOT NULL);
    INSERT INTO reports VALUES ('current', 'report-uuid', '2026-01-01T00:00:00.000Z', 'keep', '/reports/current/current/index.html');
    INSERT INTO reports VALUES ('archived', 'archived-uuid', '2026-01-02T00:00:00.000Z', 'keep', '/reports/archive/archived/index.html');
  `);
  database.exec(
    "CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, reportId TEXT NOT NULL, runDir TEXT NOT NULL, runName TEXT NOT NULL, createdAt TEXT NOT NULL)",
  );
  const records = [
    run("single"),
    { ...run("archived", { archived: true }), reportId: "archived-uuid" },
  ];
  for (const record of records)
    database
      .prepare(
        "INSERT INTO analysis_runs (id, reportId, runDir, runName, createdAt) VALUES (@id, @reportId, @runDir, @runName, @createdAt)",
      )
      .run(record);
  database.close();
  const before = analysisInventory(roots, records);
  const { execFileSync } = require("node:child_process");
  const script = `
    const assert = require('node:assert/strict');
    const store = require('./dist/db');
    for (const report of store.getAllReports()) {
      assert.equal(report.folderBirthtime, report.dateCreated);
      assert.equal(report.metadata, 'keep');
    }
    assert.equal(store.getReport('current').dateCreated, '2026-01-01T00:00:00.000Z');
    assert.equal(store.getReport('current').uuid, 'report-uuid');
    assert.equal(store.getAllAnalysisRuns().length, 2);
    assert.throws(() => store.addAnalysisRun({ id: 'new', reportId: 'report-uuid', runDir: '/unused', runName: 'new', createdAt: '' }), /already has/);
    store.addDigest({ id: 'original', reportId: 'report-uuid', traceKey: 'trace', runDir: '/tmp/digests', folder: 'trace', testTitle: 'test', createdAt: 'before' });
    store.addDigest({ id: 'replacement', reportId: 'report-uuid', traceKey: 'trace', runDir: '/tmp/digests', folder: 'trace', testTitle: 'test', createdAt: 'after' });
    assert.equal(store.getDigests('report-uuid').length, 1);
    assert.equal(store.getDigests('report-uuid')[0].id, 'original');
  `;
  for (let iteration = 0; iteration < 2; iteration++)
    execFileSync(process.execPath, ["-e", script], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, PLAYWRIGHT_REPORTS_DB_PATH: databasePath },
    });
  assert.deepEqual(analysisInventory(roots, records), before);
});

test("legacy digest relocation recovers an interrupted database update without data loss", (context) => {
  const { roots, run } = fixture(context);
  const analysis = run("preserved-analysis");
  const root = reportArtifactRoot(roots.currentPath, "report-uuid", "digests");
  fs.mkdirSync(root, { recursive: true });
  const digest = {
    id: "old-id",
    runDir: path.join(roots.currentPath, "tmp", "old-run"),
    folder: "trace",
  };
  const source = path.join(digest.runDir, digest.folder);
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "digest.json"), "original");
  assert.throws(
    () =>
      moveLegacyDigest(root, digest, () => {
        throw new Error("DB failure");
      }),
    /DB failure/,
  );
  assert.equal(
    fs.readFileSync(path.join(source, "digest.json"), "utf8"),
    "original",
  );
  fs.renameSync(source, path.join(root, "legacy-old-id"));
  let recoveredFolder;
  moveLegacyDigest(root, digest, (folder) => {
    recoveredFolder = folder;
  });
  assert.equal(recoveredFolder, "legacy-old-id");
  assert.equal(
    fs.readFileSync(path.join(root, recoveredFolder, "digest.json"), "utf8"),
    "original",
  );
  assert.ok(fs.existsSync(analysis.runDir));
});

test("installed trace-reader digest remains self-contained after publication", (context) => {
  const { root, roots } = fixture(context);
  const reportRoot = path.join(root, "synthetic-report");
  const traceDirectory = path.join(reportRoot, "data", "synthetic-trace");
  fs.mkdirSync(traceDirectory, { recursive: true });
  const events = [
    {
      type: "context-options",
      version: 8,
      origin: "testRunner",
      browserName: "chromium",
      options: {},
      platform: process.platform,
      wallTime: 1700000000000,
      monotonicTime: 0,
      sdkLanguage: "javascript",
      contextId: "test-context",
    },
    {
      type: "before",
      callId: "test@1",
      startTime: 1,
      class: "Test",
      method: "step",
      apiName: "synthetic test",
      params: {},
      title: "Synthetic test",
    },
    { type: "after", callId: "test@1", endTime: 2 },
  ];
  fs.writeFileSync(
    path.join(traceDirectory, "test.trace"),
    events.map((event) => JSON.stringify(event)).join("\n") + "\n",
  );
  const output = reportArtifactRoot(
    roots.currentPath,
    "reader-fixture",
    "digests",
  );
  fs.mkdirSync(output, { recursive: true });
  const staging = fs.mkdtempSync(path.join(output, ".staging-"));
  const cliPath = path.join(
    path.dirname(
      require.resolve("@andrii_kremlovskyi/playwright-traces-reader"),
    ),
    "cli.js",
  );
  const { execFileSync } = require("node:child_process");
  const manifest = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, "digest", traceDirectory, staging, "--format", "json"],
      { cwd: path.join(__dirname, ".."), encoding: "utf8" },
    ),
  );
  const traceKey = traceIdentity(reportRoot, traceDirectory);
  const published = publishDigest(
    output,
    traceKey,
    path.join(manifest.runDir, manifest.folder),
    () => {},
  );
  const digest = JSON.parse(
    fs.readFileSync(path.join(published, "digest.json"), "utf8"),
  );
  assert.equal(traceIdentity(reportRoot, digest.tracePath), traceKey);
  assert.equal(digest.command, "digest");
  for (const relative of Object.values(digest.files).filter(Boolean))
    assert.ok(fs.existsSync(path.join(published, relative)));
});

test("API confirmation, failed rerun and shared digest root use isolated synthetic data", async (context) => {
  const { once } = require("node:events");
  const { startHub } = require("./helpers/hub.cjs");
  const { root, child, url, reportRoot, databasePath } =
    await startHub(context);
  const reportPath = "/reports/current/fixture-report/index.html";
  async function post(endpoint, body) {
    const response = await fetch(url + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  async function info() {
    return (
      await fetch(url + "/api/report-info?reportId=fixture-report")
    ).json();
  }
  fs.writeFileSync(path.join(root, "hold-command"), "");
  const commandStarted = once(child, "message");
  const firstRequest = post("/api/failures", { reportPath });
  assert.equal((await commandStarted)[0].event, "command-started");
  assert.equal(
    (await post("/api/failures", { reportPath })).data.code,
    "FAILURE_ANALYSIS_IN_PROGRESS",
  );
  assert.equal(
    (await post("/api/archive", { reportPath })).data.code,
    "REPORT_ARTIFACTS_BUSY",
  );
  assert.equal((await post("/api/config", { currentPath: root })).status, 409);
  fs.unlinkSync(path.join(root, "hold-command"));
  child.send({ resume: true });
  const first = await firstRequest;
  assert.equal(first.status, 200);
  const original = await info();
  assert.equal(original.runs.length, 1);
  assert.match(
    original.runs[0].runName,
    /^run-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[A-Za-z0-9]{6}$/,
  );
  assert.equal(
    JSON.parse(
      fs.readFileSync(path.join(first.data.runDir, "index.json"), "utf8"),
    ).runDir,
    first.data.runDir,
  );
  const warning = await post("/api/failures", { reportPath });
  assert.equal(warning.data.code, "ANALYSIS_REPLACEMENT_REQUIRED");
  assert.equal(
    fs.readFileSync(path.join(root, "commands.log"), "utf8"),
    "failures\n",
  );
  assert.deepEqual((await info()).runs, original.runs);
  const noteName = original.runs[0].runName;
  const notePath = path.join(original.runs[0].runDir, "final-analysis.md");
  fs.writeFileSync(notePath, "Important existing note");
  const { contentVersion } = require("../dist/report-artifacts");
  const staleSave = {
    content: "Stale editor text",
    expectedVersion: contentVersion("Important existing note"),
  };
  const noteWarning = await post("/api/failures", { reportPath });
  const consent = {
    reportPath,
    replaceRunId: noteWarning.data.runId,
    analysisVersion: noteWarning.data.inventory.version,
  };
  fs.writeFileSync(path.join(root, "auth-fail"), "");
  assert.equal((await post("/api/failures", consent)).status, 500);
  assert.ok(fs.existsSync(first.data.runDir));
  fs.unlinkSync(path.join(root, "auth-fail"));
  const replacement = await post("/api/failures", consent);
  assert.equal(replacement.status, 200);
  assert.equal(fs.existsSync(first.data.runDir), false);
  const rejectedSave = await fetch(url + "/api/vault/" + noteName, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(staleSave),
  });
  assert.equal(rejectedSave.status, 409);
  assert.equal(fs.existsSync(notePath), false);
  assert.equal((await info()).runs.length, 1);
  assert.equal(
    (await post("/api/failures", consent)).data.code,
    "ANALYSIS_REPLACEMENT_REQUIRED",
  );
  const digestFirst = await post("/api/digest-test", {
    reportPath,
    tracePath: path.join(reportRoot, "data", "first.zip"),
  });
  const digestSecond = await post("/api/digest-test", {
    reportPath,
    tracePath: path.join(reportRoot, "data", "second.zip"),
  });
  assert.equal(digestFirst.status, 200, JSON.stringify(digestFirst.data));
  assert.equal(digestSecond.status, 200);
  assert.equal(
    digestFirst.data.manifest.runDir,
    digestSecond.data.manifest.runDir,
  );
  assert.notEqual(
    digestFirst.data.manifest.folder,
    digestSecond.data.manifest.folder,
  );
  const repeated = await post("/api/digest-test", {
    reportPath,
    tracePath: path.join(reportRoot, "data", "first.zip"),
  });
  assert.equal(repeated.data.digestFolder, digestFirst.data.digestFolder);
  assert.equal((await info()).digests.length, 2);
  assert.equal(
    (await fetch(url + repeated.data.digestUrl + "/digest.json")).status,
    200,
  );
  const digestInfo = await info();
  const removedDigest = digestInfo.digests[0];
  const otherDigest = digestInfo.digests[1];
  const deleteResponse = await fetch(url + "/api/digest", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      reportId: "fixture-report",
      digestId: removedDigest.id,
    }),
  });
  assert.equal(deleteResponse.status, 200);
  assert.ok(fs.existsSync(otherDigest.digestDir));
  assert.equal((await info()).digests.length, 1);
  const Database = require("better-sqlite3");
  const duplicateDir = path.join(root, "current", "tmp", "legacy-duplicate");
  fs.mkdirSync(duplicateDir);
  fs.writeFileSync(path.join(duplicateDir, "index.json"), "{}");
  const database = new Database(databasePath);
  try {
    database
      .prepare(
        "INSERT INTO analysis_runs (id, reportId, runDir, runName, createdAt) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        "duplicate",
        "fixture-uuid",
        duplicateDir,
        "legacy-duplicate",
        "2020-01-01",
      );
  } finally {
    database.close();
  }
  const duplicates = await info();
  assert.equal(duplicates.analysisInventory.duplicated, true);
  assert.equal(
    (await post("/api/failures", { reportPath })).data.code,
    "ANALYSIS_REVIEW_REQUIRED",
  );
  assert.equal(
    (
      await post("/api/analysis/consolidate", {
        reportId: "fixture-report",
        keepRunId: "duplicate",
        version: "stale",
      })
    ).status,
    409,
  );
  assert.ok(fs.existsSync(replacement.data.runDir));
  const currentRun = duplicates.analysisInventory.entries.find(
    (entry) => entry.id !== "duplicate",
  );
  const consolidated = await post("/api/analysis/consolidate", {
    reportId: "fixture-report",
    keepRunId: currentRun.id,
    version: duplicates.analysisInventory.version,
  });
  assert.equal(consolidated.status, 200, JSON.stringify(consolidated.data));
  assert.equal(fs.existsSync(duplicateDir), false);
  assert.ok(fs.existsSync(replacement.data.runDir));
  assert.equal((await info()).runs.length, 1);
  const finalWarning = await post("/api/failures", { reportPath });
  fs.writeFileSync(path.join(root, "command-fail"), "");
  const failed = await post("/api/failures", {
    reportPath,
    replaceRunId: finalWarning.data.runId,
    analysisVersion: finalWarning.data.inventory.version,
  });
  assert.equal(failed.status, 500);
  const failedInfo = await info();
  assert.equal(failedInfo.runs.length, 1);
  assert.equal(failedInfo.runs[0].runDir, failed.data.analysisResult.runDir);
  assert.equal(failed.data.analysisResult.status, "failed");
  assert.ok(fs.existsSync(path.join(failedInfo.runs[0].runDir, "summary.md")));
  assert.equal((await info()).digests.length, 1);
  fs.unlinkSync(path.join(root, "command-fail"));
  const retryWarning = await post("/api/failures", { reportPath });
  assert.equal(retryWarning.data.code, "ANALYSIS_REPLACEMENT_REQUIRED");
  const recreated = await post("/api/failures", {
    reportPath,
    replaceRunId: retryWarning.data.runId,
    analysisVersion: retryWarning.data.inventory.version,
  });
  assert.equal(recreated.status, 200);
  const lastInfo = await info();
  const retainedNote = lastInfo.runs[0].runName;
  fs.writeFileSync(
    path.join(lastInfo.runs[0].runDir, "final-analysis.md"),
    "Retain on archive",
  );
  const archived = await post("/api/archive", { reportPath });
  assert.equal(archived.status, 200);
  assert.equal(
    fs.readFileSync(
      path.join(
        root,
        "archive",
        "analysis",
        "fixture-uuid",
        retainedNote,
        "final-analysis.md",
      ),
      "utf8",
    ),
    "Retain on archive",
  );
  const archiveInfo = await (
    await fetch(url + "/api/report-info?reportId=" + archived.data.newName)
  ).json();
  assert.equal(archiveInfo.runs.length, 1);
  assert.equal(archiveInfo.digests.length, 0);
  assert.equal(archiveInfo.analysisInventory.needsReview, false);
});

async function lifecycleServer(context) {
  const root = fs.mkdtempSync(path.join(__dirname, ".artifacts-"));
  const { fork } = require("node:child_process");
  const { once } = require("node:events");
  const databasePath = path.join(root, "lifecycle.db");
  const child = fork(path.join(__dirname, "artifact-test-server.cjs"), [], {
    cwd: path.join(__dirname, ".."),
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...process.env,
      ARTIFACT_TEST_ROOT: root,
      PLAYWRIGHT_REPORTS_DB_PATH: databasePath,
    },
  });
  let database;
  context.after(async () => {
    database?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const [{ url }] = await once(child, "message");
  const Database = require("better-sqlite3");
  database = new Database(databasePath);
  const request = async (route, body, method = "POST") => {
    const response = await fetch(url + route, {
      method: body === undefined ? "GET" : method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const info = async (id = "fixture-report") =>
    (await request("/api/report-info?reportId=" + encodeURIComponent(id))).data;
  const report = () =>
    database
      .prepare("SELECT * FROM reports WHERE uuid = ?")
      .get("fixture-uuid");
  const generated = await request("/api/failures", {
    reportPath: "/reports/current/fixture-report/index.html",
  });
  assert.equal(generated.status, 200);
  const run = (await info()).runs[0];
  const grouped = path.join(run.runDir, "grouped-analysis.md");
  fs.writeFileSync(grouped, "# Grouped evidence\n\nKeep exact bytes.\n");
  return { root, url, database, request, info, report, run, grouped };
}

test("rename and cross-drive archive retain identity and catalog dates through scans", async (context) => {
  const { root, request, info, report, run, database } =
    await lifecycleServer(context);
  const original = report();
  fs.writeFileSync(path.join(root, "move-birthtime"), "");
  await request("/api/digest-test", {
    reportPath: original.reportPath,
    tracePath: path.join(
      root,
      "current",
      "fixture-report",
      "data",
      "first.zip",
    ),
  });
  const renamed = await request("/api/report-rename", {
    reportId: original.id,
    newName: "renamed report",
  });
  assert.equal(renamed.status, 200);
  assert.notEqual(report().folderBirthtime, original.dateCreated);
  assert.equal(report().dateCreated, original.dateCreated);
  const catalog = (await request("/api/reports")).data;
  assert.equal(catalog.current[0].createdAt, original.dateCreated);
  assert.equal(catalog.current[0].uuid, original.uuid);
  assert.equal((await info("renamed report")).runs[0].runName, run.runName);
  assert.equal((await info("renamed report")).digests.length, 1);
  const date = original.dateCreated.slice(0, 10);
  assert.equal(
    (await request(`/api/report-search?rangeStart=${date}&rangeEnd=${date}`))
      .data.current.length,
    1,
  );
  fs.writeFileSync(path.join(root, "cross-drive"), "");
  const archived = await request("/api/archive", {
    reportPath: renamed.data.newPath,
  });
  assert.equal(archived.status, 200, JSON.stringify(archived.data));
  await request("/api/reports");
  assert.equal(report().dateCreated, original.dateCreated);
  assert.equal(
    (await info(archived.data.newName)).runs[0].runName,
    run.runName,
  );
  assert.equal(
    (await request(`/api/report-search?rangeStart=${date}&rangeEnd=${date}`))
      .data.archive.length,
    1,
  );
  database
    .prepare("UPDATE reports SET folderBirthtime = ? WHERE uuid = ?")
    .run("2000-01-01T00:00:00.000Z", original.uuid);
  await request("/api/reports");
  assert.equal(
    report(),
    undefined,
    "A genuinely mismatched instance must not inherit the UUID",
  );
});

for (const mode of [
  "grouped",
  "final",
  "archived-final",
  "neither",
  "no-vault",
]) {
  test(`archive preserves the selected ${mode} artifact and its lifecycle`, async (context) => {
    const { root, url, request, info, report, run, grouped, database } =
      await lifecycleServer(context);
    const original = report();
    const content = fs.readFileSync(grouped, "utf8");
    if (mode === "neither") {
      fs.unlinkSync(grouped);
      database
        .prepare("UPDATE analysis_runs SET groupedAnalysisPath = ''")
        .run();
    }
    if (mode === "final" || mode === "archived-final") {
      database.prepare("UPDATE analysis_runs SET storageVersion = 0").run();
      const directory =
        mode === "final"
          ? path.join(root, "vault")
          : path.join(root, "archive", "analysis");
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, run.runName + ".md"), "Final note");
    }
    if (mode === "no-vault")
      assert.equal(
        (await request("/api/config", { vaultPath: "" })).status,
        400,
      );
    const archived = await request("/api/archive", {
      reportPath: original.reportPath,
    });
    assert.equal(archived.status, 200, JSON.stringify(archived.data));
    await request("/api/reports");
    const current = await info(archived.data.newName);
    assert.equal(current.runs.length, 1);
    assert.equal(current.runs[0].runDir, "");
    assert.equal(fs.existsSync(run.runDir), false);
    assert.equal(fs.existsSync(path.dirname(run.runDir)), false);
    assert.equal(current.analysisInventory.needsReview, false);
    const final = mode === "final" || mode === "archived-final";
    const fallback = mode === "grouped" || mode === "no-vault";
    assert.equal(current.runs[0].analysisFileExists, final);
    assert.equal(current.runs[0].groupedAnalysisExists, fallback);
    const preserved = path.join(
      root,
      "archive",
      "analysis",
      original.uuid,
      run.runName,
      "grouped-analysis.md",
    );
    assert.equal(fs.existsSync(preserved), fallback);
    const agent = (await request("/api/agent/reports/search?scope=archive"))
      .data;
    assert.deepEqual(
      agent.reports[0].analysisFiles,
      final ? [run.runName] : [],
    );
    assert.equal(
      (await request("/api/agent/vault/list")).data.files.some(
        (file) => file.filename === run.runName,
      ),
      final,
    );
    if (fallback) {
      assert.equal(fs.readFileSync(preserved, "utf8"), content);
      assert.equal(current.runs[0].groupedAnalysisFile, preserved);
      assert.equal(
        (await fetch(url + current.runs[0].groupedAnalysisUrl)).status,
        200,
      );
      const route = `/api/analysis-run/grouped-analysis?reportId=${archived.data.newName}&runName=${run.runName}`;
      const { contentVersion } = require("../dist/report-artifacts");
      assert.equal(
        (
          await request(
            route,
            { content: "Edited", expectedVersion: contentVersion(content) },
            "PUT",
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await request(
            route,
            { content: "Stale", expectedVersion: contentVersion(content) },
            "PUT",
          )
        ).status,
        409,
      );
      assert.equal(fs.readFileSync(preserved, "utf8"), "Edited");
      await request(
        "/api/analysis-run/analysis-file",
        { reportId: archived.data.newName, runName: run.runName },
        "DELETE",
      );
      assert.equal((await info(archived.data.newName)).runs.length, 1);
    }
    assert.equal(
      (await request("/api/delete", { reportPath: report().reportPath }))
        .status,
      200,
    );
    assert.equal(fs.existsSync(preserved), false);
  });
}

test("archive only prunes empty temp directories belonging to the report", async (context) => {
  const { root, request, report, run } = await lifecycleServer(context);
  const currentPath = path.join(root, "current");
  const { uuid, reportPath } = report();
  const untracked = path.join(path.dirname(run.runDir), "keep.txt");
  fs.writeFileSync(untracked, "Keep this file");
  const emptyDigests = reportArtifactRoot(currentPath, uuid, "digests");
  const otherReport = reportArtifactRoot(currentPath, "other-uuid", "analysis");
  fs.mkdirSync(emptyDigests);
  fs.mkdirSync(otherReport);

  const archived = await request("/api/archive", { reportPath });
  assert.equal(archived.status, 200, JSON.stringify(archived.data));
  assert.equal(fs.existsSync(emptyDigests), false);
  assert.equal(fs.readFileSync(untracked, "utf8"), "Keep this file");
  assert.ok(fs.existsSync(otherReport));
});

for (const failure of [
  "destination-conflict",
  "unwritable-directory",
  "move-db-fail",
  "cross-drive-db-fail",
]) {
  test(`archive ${failure} preserves the source and mappings`, async (context) => {
    const { root, request, info, report, run, grouped } =
      await lifecycleServer(context);
    const original = report();
    const directory = path.join(
      root,
      "archive",
      "analysis",
      original.uuid,
      run.runName,
    );
    const destination = path.join(directory, "grouped-analysis.md");
    if (failure === "destination-conflict") {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(destination, "Unrelated existing file");
    } else if (failure === "unwritable-directory") {
      fs.writeFileSync(
        path.join(root, "archive", "analysis"),
        "Not a directory",
      );
    } else {
      fs.writeFileSync(path.join(root, "move-db-fail"), "");
      if (failure === "cross-drive-db-fail") {
        fs.writeFileSync(path.join(root, "cross-drive"), "");
        fs.writeFileSync(path.join(root, "move-birthtime"), "");
      }
    }
    const result = await request("/api/archive", {
      reportPath: original.reportPath,
    });
    assert.ok(result.status >= 400, JSON.stringify(result.data));
    assert.equal(report().id, original.id);
    assert.equal(report().uuid, original.uuid);
    assert.equal(report().dateCreated, original.dateCreated);
    assert.ok(fs.existsSync(grouped));
    assert.ok(
      fs.existsSync(path.join(root, "current", original.id, "index.html")),
    );
    assert.equal((await info()).runs[0].runName, run.runName);
    await request("/api/reports");
    assert.equal(report().uuid, original.uuid);
    if (failure === "destination-conflict")
      assert.equal(
        fs.readFileSync(destination, "utf8"),
        "Unrelated existing file",
      );
    if (failure.endsWith("db-fail"))
      assert.equal(fs.existsSync(destination), false);
  });
}

test("archive preserves legacy mappings individually and rejects shared or unsafe artifacts", (context) => {
  const { roots, run } = fixture(context);
  const { preserveArchiveAnalyses } = require("../dist/report-artifacts");
  const first = run("final-and-grouped");
  const second = run("grouped-only", { note: false });
  const records = [first, second];
  const before = analysisInventory(roots, records);
  assert.throws(
    () =>
      preserveArchiveAnalyses(roots, records, [
        { ...second, reportId: "other" },
      ]),
    /Another report/,
  );
  const originalCopy = fs.copyFileSync;
  fs.copyFileSync = (source, destination, flags) => {
    if (source === path.join(second.runDir, "grouped-analysis.md"))
      throw Object.assign(new Error("Synthetic file copy failure"), {
        code: "EPERM",
      });
    return originalCopy(source, destination, flags);
  };
  try {
    assert.throws(
      () => preserveArchiveAnalyses(roots, records, []),
      /Synthetic file copy failure/,
    );
    assert.deepEqual(analysisInventory(roots, records), before);
  } finally {
    fs.copyFileSync = originalCopy;
  }
  const saved = preserveArchiveAnalyses(roots, records, []);
  assert.equal(saved.artifacts.length, 2);
  assert.equal(
    fs.readFileSync(
      path.join(
        roots.archivePath,
        "analysis",
        first.reportId,
        first.runName,
        "final-analysis.md",
      ),
      "utf8",
    ),
    "Saved final-and-grouped",
  );
  assert.equal(
    fs.readFileSync(
      path.join(
        roots.archivePath,
        "analysis",
        second.reportId,
        second.runName,
        "grouped-analysis.md",
      ),
      "utf8",
    ),
    "Grouped grouped-only",
  );
  assert.ok(fs.existsSync(second.runDir));
  saved.rollback();
  assert.deepEqual(analysisInventory(roots, records), before);
  const outside = path.join(roots.vaultPath, "outside.md");
  fs.mkdirSync(roots.vaultPath, { recursive: true });
  fs.writeFileSync(outside, "Not owned grouped output");
  fs.unlinkSync(path.join(second.runDir, "grouped-analysis.md"));
  fs.symlinkSync(
    process.platform === "win32" ? roots.vaultPath : outside,
    path.join(second.runDir, "grouped-analysis.md"),
    process.platform === "win32" ? "junction" : "file",
  );
  assert.throws(
    () => preserveArchiveAnalyses(roots, [second], []),
    /Symbolic links/,
  );
  assert.equal(fs.readFileSync(outside, "utf8"), "Not owned grouped output");
});

test("archived grouped inventory versions and duplicate cleanup include preserved files", (context) => {
  const { roots, run } = fixture(context);
  const records = [
    run("older", { archived: true, note: false }),
    run("newer", { archived: true, note: false }),
  ];
  const directory = path.join(
    roots.archivePath,
    "analysis",
    "grouped-analysis",
  );
  fs.mkdirSync(directory, { recursive: true });
  for (const record of records)
    fs.writeFileSync(
      path.join(directory, record.runName + ".md"),
      record.runName,
    );
  const original = analysisInventory(roots, records);
  assert.equal(original.duplicated, true);
  fs.writeFileSync(path.join(directory, "older.md"), "changed");
  assert.throws(
    () => removeAnalysisArtifacts(roots, records, original.version, "newer"),
    /changed/,
  );
  const current = analysisInventory(roots, records);
  removeAnalysisArtifacts(roots, records, current.version, "newer");
  assert.equal(fs.existsSync(path.join(directory, "older.md")), false);
  assert.equal(
    fs.readFileSync(path.join(directory, "newer.md"), "utf8"),
    "newer",
  );
  fs.writeFileSync(
    path.join(roots.archivePath, "analysis", "newer.md"),
    "Final newer",
  );
  assert.equal(analysisInventory(roots, [records[1]]).needsReview, false);
});

test("rename failure rolls back while replaced sources reject moves without remapping", async (context) => {
  const { root, database, request, info, report, grouped } =
    await lifecycleServer(context);
  const original = report();
  fs.writeFileSync(path.join(root, "move-db-fail"), "");
  const failed = await request("/api/report-rename", {
    reportId: original.id,
    newName: "failed rename",
  });
  assert.equal(failed.status, 500);
  await request("/api/reports");
  assert.equal(report().id, original.id);
  assert.equal((await info()).runs.length, 1);
  assert.ok(fs.existsSync(grouped));
  database
    .prepare("UPDATE reports SET folderBirthtime = ? WHERE uuid = ?")
    .run("2000-01-01T00:00:00.000Z", original.uuid);
  assert.equal(
    (
      await request("/api/report-rename", {
        reportId: original.id,
        newName: "replaced",
      })
    ).status,
    409,
  );
  assert.equal(
    (await request("/api/archive", { reportPath: original.reportPath })).status,
    409,
  );
  assert.equal(report().id, original.id);
  assert.ok(fs.existsSync(grouped));
});
