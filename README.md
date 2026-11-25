<div align="center">
  <img src="https://playwright.dev/img/playwright-logo.svg" alt="Playwright logo" width="100" />
  <h1>Playwright Test Reports Central</h1>
  <p><em>A local dashboard to run, view, archive, and analyze Playwright tests and reports.</em></p>

[![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express.js](https://img.shields.io/badge/Express.js-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![PM2](https://img.shields.io/badge/PM2-2B037A?style=for-the-badge&logo=pm2&logoColor=white)](https://pm2.keymetrics.io/)

<br />
<img src="./screenshots/dashboard.png" alt="Playwright Reports dashboard" width="800" />
</div>

## What it does

Playwright Test Reports Central brings local Playwright workflows into one dashboard:

- Open, search, label, archive, and delete Playwright HTML reports.
- Run local or BrowserStack tests with saved project presets and live terminal output.
- Analyze failed tests with [`@andrii_kremlovskyi/playwright-traces-reader`](https://www.npmjs.com/package/@andrii_kremlovskyi/playwright-traces-reader) and GitHub Copilot.
- Digest individual traces into structured steps, network data, and console output.
- Review and apply failed aria snapshot updates.
- View and edit Markdown analysis notes associated with reports.
- Expose a local-first API for agents to discover and prepare reports for analysis.

The application runs locally because it needs access to Playwright projects, report directories, SQLite, and the host filesystem.

## Documentation

| Guide                                         | What it covers                                                      |
| --------------------------------------------- | ------------------------------------------------------------------- |
| [Documentation home](docs/index.md)           | Guided entry point and workflow map                                 |
| [Getting started](docs/getting-started.md)    | Installation, startup, PM2, and launch on reboot                    |
| [Configuration](docs/configuration.md)        | Paths, BrowserStack, Copilot, and model selection                   |
| [Running tests](docs/running-tests.md)        | Projects, presets, options, BrowserStack, and live output           |
| [Managing reports](docs/reports.md)           | Search, metadata, bulk actions, archive, delete, traces, and notes  |
| [Failure analysis](docs/failure-analysis.md)  | Analyze failed attempts and inspect generated output                |
| [Trace digestion](docs/trace-digestion.md)    | Parse one test trace into structured data                           |
| [Aria snapshot fixer](docs/aria-snapshots.md) | Review and apply failed accessibility snapshots                     |
| [Agent API](docs/agent-api.md)                | Discover and prepare reports for `playwright-traces-reader`         |
| [Troubleshooting](docs/troubleshooting.md)    | Startup, report discovery, runner, Copilot, and BrowserStack checks |

## Copilot skill

The [`playwright-reports` skill](templates/skills/playwright-reports/SKILL.md)
queries a running hub from any working directory. It can:

- Find current or archived reports by metadata, date or recency and resolve their local paths.
- Label a newly downloaded CI report by its exact folder, without guessing from dates or existing metadata.
- Find the registered failure-analysis output directory, its grouped issues, optional final assessment, and per-attempt evidence.
- Start **Analyze Failures** on an explicitly requested current report; replacing existing output requires separate confirmation.
- Compare test durations, failures and retries across reports and investigate when a slowdown began.
- Resolve an exact test attempt to its report link and available traces for a local trace reader.

From this checkout:

```bash
npm run build
node dist/cli.js init-skills
```

This installs **only** `~/.copilot/skills/playwright-reports/SKILL.md` (or
`$COPILOT_HOME/skills/playwright-reports/SKILL.md` if configured). Start a fresh
Copilot chat or use `/skills reload` in Copilot CLI. If the package is installed
in your project, `npx playwright-reports init-skills` does the same thing.

For a project-only install, pass its directory: `init-skills .` targets the
current project's `.github/skills/`. Existing files are skipped unless you pass
`--force`. Neither mode removes older skills, installs the reader's
`analyze-playwright-traces` skill, or starts the hub. See the [Agent API](docs/agent-api.md)
for endpoints and verification.

## Development

See [ARCHITECTURE.md](ARCHITECTURE.md) before changing report discovery, filesystem synchronization, database identity, or analysis workflows.
See [Development and Local Validation](docs/development.md) for supported Node
versions, foreground startup and the isolated Node/browser test commands.
Tests remain local; no CI test workflow is configured.

```bash
npm run build
npm test
npm run test:browser
```

### Dependency Maintenance

PM2 7.0.4 still pins vulnerable transitive dependencies. Scoped overrides use
`js-yaml` 4.3.2, `basic-ftp` 6.2.3 and `chokidar` 4.0.3 until PM2 updates them.
Chokidar 4 removes the vulnerable glob parser and optional `fsevents` install
script, but no longer supports glob patterns. This project's PM2 configuration
has `watch: false`; if enabling it, use literal file/directory paths and regular
expressions for exclusions. Compatibility tests cover PM2 startup/restart,
directory watching and the dependency APIs used by PM2.

The Markdown renderer requires `markdown-it` 14.3.3 or later within major 14.
The lockfile also retains patched PM2 networking dependencies:
`follow-redirects` 1.16.2 and `ip-address` 10.7.4. These satisfy upstream ranges
without additional overrides or a PM2 upgrade. Local compatibility tests cover
redirect handling, IPv6 parsing and vault Markdown rendering.

Runner config discovery uses `glob` 14.0.4 with `minimatch` 11.0.5 to address
cancellation and resource-exhaustion advisories. Compatibility tests cover
config extensions, literal paths, hidden files, ignored directories and symlink
exclusions. The lockfile also updates Express's `body-parser` to 2.4.0 and `qs`
to 6.17.1 within its existing dependency ranges.

The installed `better-sqlite3` version has an explicit install-script approval
for its native binary/build step. Review and approve a new version explicitly
when upgrading it; do not grant blanket install-script approval. Use `npm audit`
and `npm test` after dependency changes. Avoid `npm audit fix --force`, which can
downgrade PM2 and introduce other vulnerable dependencies.

## Disclaimer

"Playwright" is a trademark of Microsoft Corporation. This independent, community-driven project is not affiliated with, endorsed by, or sponsored by Microsoft or the official Playwright team.

## License

This project is available under the [MIT License](LICENSE).
