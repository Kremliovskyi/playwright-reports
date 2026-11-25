const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { startHub } = require("./helpers/hub.cjs");
const { reportHtml, trendTest } = require("./trends-fixture.cjs");

const cli = path.resolve(__dirname, "../dist/cli.js");
const run = (args, options) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", ...options });

test("installs only the merged skill in the personal home by default and preserves project opt-in", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "reports-skills-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const cwd = path.join(root, "unrelated project");
  await fs.mkdir(cwd);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.COPILOT_HOME;
  const install = (...args) => {
    const result = run(["init-skills", ...args], { cwd, env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trimEnd();
  };
  const name = "playwright-reports";
  const template = await fs.readFile(
    path.resolve(__dirname, "../templates/skills", name, "SKILL.md"),
    "utf8",
  );
  const skillsDir = path.join(home, ".copilot", "skills");
  const skillPath = path.join(skillsDir, name, "SKILL.md");
  assert.deepEqual(JSON.parse(install()), {
    schemaVersion: 1,
    command: "init-skills",
    skills: [{ name, skillPath, status: "installed" }],
  });
  assert.deepEqual(await fs.readdir(skillsDir), [name]);
  assert.equal(await fs.readFile(skillPath, "utf8"), template);
  assert.match(template, /^---\r?\nname: playwright-reports\r?\ndescription: /);
  await fs.writeFile(skillPath, "personal edits");
  assert.equal(JSON.parse(install()).skills[0].status, "skipped");
  assert.equal(await fs.readFile(skillPath, "utf8"), "personal edits");
  assert.equal(
    install("--force", "--format", "text"),
    `installed: ${skillPath}`,
  );
  assert.equal(await fs.readFile(skillPath, "utf8"), template);
  await assert.rejects(fs.stat(path.join(cwd, ".github")), { code: "ENOENT" });

  env.COPILOT_HOME = path.join(root, "custom home");
  const customPath = path.join(env.COPILOT_HOME, "skills", name, "SKILL.md");
  assert.equal(JSON.parse(install()).skills[0].skillPath, customPath);
  assert.equal(await fs.readFile(customPath, "utf8"), template);
  const projectPath = path.join(
    await fs.realpath(cwd), ".github", "skills", name, "SKILL.md",
  );
  assert.equal(JSON.parse(install(".")).skills[0].skillPath, projectPath);
  assert.equal(await fs.readFile(projectPath, "utf8"), template);
});

test("installer rejects invalid commands and options", () => {
  for (const args of [
    ["unknown"],
    ["init-skills", "--format", "yaml"],
    ["init-skills", "--unknown"],
  ]) {
    const result = run(args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
  }
});

test("reports skill finds registered output, compares current and archived reports, and resolves the selected retry", async (context) => {
  const { url, root, reportRoot, request } = await startHub(context, "browser");
  const archiveRoot = path.join(root, "archive", "previous run");
  await fs.mkdir(path.join(archiveRoot, "data"), { recursive: true });
  await fs.writeFile(path.join(archiveRoot, "index.html"), reportHtml());
  const startTime = "2026-06-02T07:00:00.000Z";
  const flaky = trendTest({
    outcome: "flaky",
    duration: 200000,
    results: [
      { retry: 0, status: "failed", startTime, duration: 50000 },
      {
        retry: 3, status: "passed", startTime, duration: 150000,
        attachments: [{ name: "trace", path: "data/second.zip" }],
      },
    ],
  });
  await fs.writeFile(
    path.join(reportRoot, "index.html"),
    reportHtml([flaky], { startTime: Date.parse(startTime) }),
  );
  // Index the fixture once, as the dashboard would, before exercising the read-only workflow.
  assert.equal((await fetch(url + "/api/reports")).status, 200);
  const response = await fetch(url + "/api/agent/reports/search?scope=current");
  assert.equal(response.status, 200);
  const search = await response.json();
  assert.equal(search.reports.length, 2);
  const report = search.reports.find((entry) => entry.uuid === "fixture-uuid");
  assert.deepEqual(report.analysisFiles, ["fixture-report-analysis-0"]);
  const prepare = await fetch(
    url +
      "/api/agent/reports/prepare?" +
      new URLSearchParams({ reportRef: report.reportRef }),
  );
  assert.equal(prepare.status, 200);
  const prepared = await prepare.json();
  assert.equal(prepared.report.uuid, report.uuid);
  assert.equal(
    prepared.analysisTarget.reportRootPath,
    path.join(root, "current/fixture-report"),
  );
  assert.ok(
    (await fs.stat(prepared.analysisTarget.reportDataPath)).isDirectory(),
  );
  const info = await request(
    "/api/report-info?" + new URLSearchParams({ reportId: report.id }), undefined, "GET",
  );
  assert.equal(info.status, 200);
  assert.equal(info.data.reportUuid, report.uuid);
  assert.equal(info.data.analysisInventory.needsReview, false);
  const [run] = info.data.runs;
  assert.equal(run.runDirExists, true);
  assert.equal(run.groupedAnalysisExists, true);
  assert.equal(await fs.readFile(run.groupedAnalysisFile, "utf8"), "Grouped fixture-report-analysis-0");
  assert.equal(run.analysisFileExists, true);
  assert.equal(await fs.readFile(run.analysisFile, "utf8"), "Preserve fixture-report-analysis-0");
  assert.equal((await fetch(url + "/api/agent/vault/missing")).status, 404);
  assert.equal(
    (await fetch(url + "/api/agent/reports/prepare?reportRef=missing")).status,
    404,
  );
  assert.equal(
    (await fetch(url + "/api/agent/reports/search?rangeStart=2026-02-30"))
      .status,
    400,
  );
  assert.equal(
    (
      await (
        await fetch(url + "/api/agent/reports/search?query=no-matches")
      ).json()
    ).totalCount,
    0,
  );
  assert.equal(
    (
      await (
        await fetch(url + "/api/agent/reports/search?query=Synthetic&limit=1")
      ).json()
    ).reports.length,
    1,
  );
  const archives = await (
    await fetch(url + "/api/agent/reports/search?scope=archive")
  ).json();
  assert.equal(archives.reports.length, 1);
  const [previous] = archives.reports;
  assert.deepEqual(previous.analysisFiles, []);
  const history = await request("/api/trends", {
    reportUuids: [previous.uuid, report.uuid],
    testQuery: "completes the order",
  });
  assert.equal(history.status, 200);
  const past = history.data.candidates.find((entry) => entry.reportUuid === previous.uuid);
  const current = history.data.candidates.find((entry) => entry.reportUuid === report.uuid);
  assert.deepEqual([past.passed, past.total], [120000, 120000]);
  assert.deepEqual([current.passed, current.total], [150000, 200000]);
  const { version } = history.data.reports.find((entry) => entry.uuid === current.reportUuid);
  const passed = current.attempts.find((attempt) => attempt.status === "passed");
  const params = new URLSearchParams({
    testId: current.testId, version, run: String(passed.index),
  });
  const resolved = await request(
    `/api/agent/trends/reports/${current.reportUuid}/attempt?${params}`, undefined, "GET",
  );
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.attempt.retry, 3);
  assert.equal(resolved.data.traceAvailability, "available");
  assert.deepEqual(
    resolved.data.traces.map((trace) => trace.tracePath),
    [path.join(reportRoot, "data", "second.zip")],
  );
  const Database = require("better-sqlite3");
  const database = new Database(path.join(root, "app.db"), { readonly: true });
  try {
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM analysis_runs").get()
        .count,
      3,
    );
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM digests").get().count,
      0,
    );
  } finally {
    database.close();
  }
  await assert.rejects(fs.stat(path.join(root, "commands.log")), {
    code: "ENOENT",
  });
});

test(
  "real report skill handoff and trace command matrix preserve all source files",
  {
    skip: !process.env.PW_REPORTS_SKILL_REPORT,
    timeout: 240000,
  },
  async (context) => {
    const { createHash } = require("node:crypto");
    const {
      parseTrendReport,
      resolveTrendAttempt,
    } = require("../dist/report-trends");
    const reportRoot = path.resolve(process.env.PW_REPORTS_SKILL_REPORT);
    const readerCli =
      process.env.PW_REPORTS_READER_CLI ||
      require.resolve("@andrii_kremlovskyi/playwright-traces-reader/dist/cli.js");
    const scratch = await fs.mkdtemp(
      path.join(os.tmpdir(), "reports-real-skill-"),
    );
    const fingerprint = async () => {
      const hash = createHash("sha256");
      const visit = async (relative) => {
        const target = path.join(reportRoot, relative);
        const stat = await fs.lstat(target);
        hash.update(
          JSON.stringify([
            relative,
            stat.mode,
            stat.size,
            stat.mtimeMs,
            stat.ctimeMs,
          ]),
        );
        if (stat.isDirectory()) {
          for (const name of (await fs.readdir(target)).sort())
            await visit(path.join(relative, name));
        } else if (stat.isSymbolicLink()) {
          hash.update(await fs.readlink(target));
        } else {
          hash.update(await fs.readFile(target));
        }
      };
      await visit("");
      return hash.digest("hex");
    };
    const before = await fingerprint();
    context.after(async () => {
      try {
        assert.equal(
          await fingerprint(),
          before,
          "The source report must remain unchanged",
        );
      } finally {
        await fs.rm(scratch, { recursive: true, force: true });
      }
    });
    const executed = new Set();
    const reader = (...args) => {
      const result = spawnSync(process.execPath, [readerCli, ...args], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 120000,
      });
      assert.equal(result.status, 0, `${args[0]}: ${result.stderr}`);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.command, args[0]);
      executed.add(args[0]);
      return payload;
    };
    reader("init-skills", scratch);
    const report = {
      uuid: "read-only-real-fixture",
      name: "real-fixture",
      metadata: "",
      createdAt: (await fs.stat(reportRoot)).birthtime.toISOString(),
      timestamp: "",
      timeSource: "catalog",
      version: "",
      scope: "current",
    };
    const html = await fs.readFile(path.join(reportRoot, "index.html"), "utf8");
    const observations = parseTrendReport(html, report).flatMap(
      (series) => series.observations,
    );
    assert.ok(observations.length > 0);
    for (const status of ["passed", "failed"]) {
      const observation = observations.find((candidate) =>
        candidate.attempts.some((attempt) => attempt.status === status),
      );
      assert.ok(observation, `Fixture must include a ${status} attempt`);
      const attempt = observation.attempts.find(
        (candidate) => candidate.status === status,
      );
      const resolved = await resolveTrendAttempt(
        html,
        report,
        reportRoot,
        observation.testId,
        report.version,
        attempt.index,
      );
      assert.equal(resolved.traceAvailability, "available");
      const tracePath = resolved.traces[0].tracePath;
      const found = reader("find-traces", reportRoot, observation.title);
      assert.ok(found.traces.some((trace) => trace.tracePath === tracePath));
      const summary = reader("summary", tracePath, "--report", reportRoot);
      assert.equal(summary.summary.status, status);
      const digest = reader(
        "digest",
        tracePath,
        path.join(scratch, status),
        "--report",
        reportRoot,
      );
      assert.equal(digest.status, status);
      const digestRoot = path.join(digest.runDir, digest.folder);
      const tree = JSON.parse(
        await fs.readFile(path.join(digestRoot, "digest.json"), "utf8"),
      );
      assert.ok(tree.steps.length > 0);
      assert.ok(
        (await fs.stat(path.join(digestRoot, "network.ndjson"))).isFile(),
      );
      if (status === "passed") continue;
      reader("slow-steps", tracePath, "--limit", "5");
      reader("steps", tracePath);
      const network = reader(
        "network",
        tracePath,
        "--source",
        "all",
        "--limit",
        "3",
      );
      assert.ok(network.entries.length > 0);
      reader("request", tracePath, String(network.entries[0].id));
      reader("console", tracePath);
      reader("errors", tracePath);
      const attachments = reader("attachments", tracePath);
      assert.ok(attachments.attachments.length > 0);
      reader(
        "attachment",
        tracePath,
        String(attachments.attachments[0].id),
        "--output",
        path.join(scratch, "attachment"),
      );
      const domPath = path.join(scratch, "dom.json");
      reader(
        "dom",
        tracePath,
        "--near",
        "last",
        "--limit",
        "3",
        "--output",
        domPath,
      );
      const dom = JSON.parse(await fs.readFile(domPath, "utf8"));
      assert.ok(dom.snapshots.length > 0);
      reader("timeline", tracePath);
      const screenshots = reader(
        "screenshots",
        tracePath,
        "--out-dir",
        path.join(scratch, "screenshots"),
      );
      assert.ok(screenshots.screenshots.length > 0);
    }
    context.diagnostic(
      `${observations.length} tests; passed/failed handoff; commands: ${[...executed].join(", ")}; source fingerprint checked`,
    );
  },
);
