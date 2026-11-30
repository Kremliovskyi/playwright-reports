import { mkdir } from "node:fs/promises";
import { extractZipToStaging } from "./zip-extraction";

export interface ExtractionTask {
  zipFile: string;
  stagingDir: string;
}

export type ExtractionResult =
  | { ok: true }
  | { ok: false; error: string };

process.on("message", async (task: ExtractionTask) => {
  let result: ExtractionResult;
  try {
    await mkdir(task.stagingDir);
    const entries = await extractZipToStaging(task.zipFile, task.stagingDir, {
      preserveFileTimes: true,
    });
    if (!entries) throw new Error("Trace ZIP is empty.");
    result = { ok: true };
  } catch (error) {
    result = {
      ok: false,
      error: `Failed to extract ${task.zipFile}: ${error instanceof Error ? error.message : String(error)}`
    };
  }
  if (process.connected)
    process.send?.(result, (error) => {
      if (error) {
        console.error("Extraction worker IPC error:", error);
        process.exitCode = 1;
        if (process.connected) process.disconnect?.();
      }
    });
});
