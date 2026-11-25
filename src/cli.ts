#!/usr/bin/env node
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { constants } from "node:fs";
import { parseArgs } from "node:util";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: "string", short: "f", default: "json" },
      force: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false }
    }
  });
  if (values.help) {
    console.log(
      "Usage: playwright-reports init-skills [targetDir] [--format json|text] [--force]\n" +
      "Installs playwright-reports in the personal Copilot skills directory (~/.copilot/skills by default).\n" +
      "Pass a project directory to install in its .github/skills instead."
    );
    return;
  }
  if (positionals[0] !== "init-skills" || positionals.length > 2)
    throw new Error("Expected: playwright-reports init-skills [targetDir]");
  if (values.format !== "json" && values.format !== "text")
    throw new Error('Invalid format. Expected "json" or "text".');
  const name = "playwright-reports";
  const source = path.resolve(__dirname, "../templates/skills", name, "SKILL.md");
  const skillsDir =
    positionals[1] === undefined
      ? path.resolve(
          process.env.COPILOT_HOME || path.join(homedir(), ".copilot"),
          "skills"
        )
      : path.resolve(positionals[1], ".github/skills");
  const skillPath = path.join(skillsDir, name, "SKILL.md");
  await fs.mkdir(path.dirname(skillPath), { recursive: true });
  let status = "installed";
  try {
    await fs.copyFile(
      source,
      skillPath,
      values.force ? 0 : constants.COPYFILE_EXCL
    );
  } catch (error) {
    if (!values.force && (error as NodeJS.ErrnoException).code === "EEXIST")
      status = "skipped";
    else throw error;
  }
  console.log(
    values.format === "json"
      ? JSON.stringify(
          {
            schemaVersion: 1,
            command: "init-skills",
            skills: [{ name, skillPath, status }]
          },
          null,
          2
        )
      : `${status}: ${skillPath}`
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
