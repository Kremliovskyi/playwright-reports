import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { openPromise } from "yauzl";

interface ExtractionOptions {
  signal?: AbortSignal;
  checkLimits?: (entries: number, bytes: number, depth: number) => void;
  preserveFileTimes?: boolean;
}

// The caller owns an empty private staging directory and its cleanup.
export async function extractZipToStaging(
  file: string,
  root: string,
  { signal, checkLimits, preserveFileTimes }: ExtractionOptions = {},
): Promise<number> {
  const zip = await openPromise(file, { strictFileNames: true });
  try {
    let bytes = 0;
    let files = 0;
    const directories = new Set<string>();
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      const directory = entry.fileName.endsWith("/");
      const parts = entry.fileName.replace(/\/$/, "").split("/");
      if (parts.some((part) =>
        !part || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
        /^(con|conin\$|conout\$|prn|aux|nul|(?:com|lpt)[1-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i.test(part),
      ))
        throw new Error("Unsafe path in ZIP.");
      const type = (entry.externalFileAttributes >>> 16) & 0o170000;
      if (
        (type && type !== (directory ? 0o040000 : 0o100000)) ||
        (entry.externalFileAttributes & 0x400) || // Windows reparse point
        (directory && entry.uncompressedSize !== 0) || !entry.canDecodeFileData()
      )
        throw new Error("ZIP entries must be unencrypted regular files or directories.");
      const parents = directory ? parts : parts.slice(0, -1);
      if (!directory) files++;
      bytes += entry.uncompressedSize;
      const checkSize = () => checkLimits?.(
        Math.max(zip.entryCount, directories.size + files), bytes, parents.length,
      );
      checkSize();
      let parent = root;
      for (const part of parents) {
        parent = path.join(parent, part);
        if (directories.has(parent)) continue;
        directories.add(parent);
        checkSize();
        await fs.promises.mkdir(parent);
      }
      if (directory) continue;
      const target = path.join(root, ...parts);
      const stream = await zip.openReadStreamPromise(entry);
      let crc = 0;
      stream.on("data", (chunk: Buffer) => { crc = crc32(chunk, crc); });
      await pipeline(stream, fs.createWriteStream(target, { flags: "wx" }), { signal });
      if (crc !== entry.crc32)
        throw new Error(`ZIP entry checksum mismatch: ${entry.fileName}`);
      if (preserveFileTimes) {
        const time = entry.getLastModDate({ forceDosFormat: true });
        try {
          await fs.promises.utimes(target, time, time);
        } catch (error) {
          console.warn(`Could not restore ZIP timestamp for ${entry.fileName}:`, error);
        }
      }
    }
    return zip.entryCount;
  } finally {
    zip.close();
  }
}
