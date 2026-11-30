import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ArtifactError, assertOwnedPath } from "./report-artifacts";
import { extractZipToStaging } from "./zip-extraction";

export const MAX_FILES = 100_000;
export const MAX_BYTES = 10 * 1024 * 1024 * 1024;
export const MAX_DEPTH = 128;
export const MAX_METADATA_BYTES = 16 * 1024 * 1024;

export interface ImportSource {
  root: string;
  sourcePath: string;
  flatZipName?: string;
  checkArchive?: () => void;
}

async function selectRoot(root: string, zipped = false): Promise<string> {
  const isBundle = (candidate: string) =>
    fs.existsSync(path.join(candidate, "index.json")) ||
    fs.existsSync(path.join(candidate, "analysis-result.json"));
  if (isBundle(root)) return root;
  const candidates = (await fs.promises.readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && isBundle(path.join(root, entry.name)))
    .map((entry) => path.join(root, entry.name));
  if (candidates.length !== 1)
    throw new ArtifactError(
      "SELECT_BUNDLE",
      zipped
        ? "The ZIP must contain one analysis run at its root or in one immediate run directory."
        : candidates.length
          ? `Select one exact run directory:\n${candidates.join("\n")}`
          : "No analysis bundle was found in this directory.",
    );
  assertOwnedPath(root, candidates[0]);
  return candidates[0];
}

async function unpackZip(file: string, root: string, signal?: AbortSignal) {
  const space = await fs.promises.statfs(root);
  const available = space.bavail * space.bsize - MAX_METADATA_BYTES;
  await extractZipToStaging(file, root, {
    signal,
    checkLimits(entries, bytes, depth) {
      if (entries > MAX_FILES)
        throw new ArtifactError("IMPORT_LIMIT", "ZIP exceeds 100,000 entries.");
      // Allow one extra directory for the enclosing run name.
      if (depth > MAX_DEPTH + 1)
        throw new ArtifactError("IMPORT_LIMIT", "ZIP directory depth exceeds the import limit.");
      if (bytes > MAX_BYTES)
        throw new ArtifactError("IMPORT_LIMIT", "ZIP expands beyond 10 GiB.");
      if (bytes > available)
        throw new ArtifactError("IMPORT_SPACE", "Insufficient free space to inspect the ZIP.");
    },
  });
}

export async function withImportSource<T>(
  input: unknown,
  use: (source: ImportSource) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  if (typeof input !== "string" || !path.isAbsolute(input.trim()))
    throw new ArtifactError(
      "INVALID_BUNDLE",
      "Enter an absolute directory or ZIP path on the dashboard machine.",
    );
  const file = path.resolve(input.trim());
  const checkPath = () => assertOwnedPath(path.parse(file).root, file);
  checkPath();
  const stat = fs.lstatSync(file, { bigint: true });
  if (stat.isDirectory()) {
    const root = await selectRoot(file);
    return use({ root, sourcePath: root });
  }
  if (!stat.isFile() || stat.nlink !== 1n || !/\.zip$/i.test(file))
    throw new ArtifactError("INVALID_BUNDLE", "Source must be a directory or a regular .zip file.");
  const checkArchive = () => {
    checkPath();
    const current = fs.lstatSync(file, { bigint: true });
    if (stat.dev !== current.dev || stat.ino !== current.ino ||
        stat.size !== current.size || stat.ctimeNs !== current.ctimeNs)
      throw new ArtifactError("ANALYSIS_CHANGED", "Source ZIP changed. Inspect again.");
  };
  const scratch = await fs.promises.mkdtemp(path.join(await fs.promises.realpath(os.tmpdir()), "analysis-zip-"));
  try {
    try {
      await unpackZip(file, scratch, signal);
    } catch (error) {
      if (error instanceof ArtifactError || signal?.aborted) throw error;
      throw new ArtifactError("INVALID_BUNDLE", `Cannot unpack analysis ZIP: ${String(error)}`);
    }
    checkArchive();
    const root = await selectRoot(scratch, true);
    return await use({
      root, sourcePath: file, checkArchive,
      flatZipName: root === scratch ? path.parse(file).name : undefined,
    });
  } finally {
    await fs.promises.rm(scratch, { recursive: true, force: true });
  }
}
