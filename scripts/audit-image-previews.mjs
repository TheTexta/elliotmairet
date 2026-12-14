// Offline only: stdout is a JSON Lines journal, no mutation mode or cloud imports.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { socialPreview, verifyPreview } from "../lib/r2/image-variants.ts";
import { variantPrefix } from "../lib/r2/variant-keys.ts";

export async function auditPreviews({ photographs, variants }, emit) {
  if (!Array.isArray(photographs) || !Array.isArray(variants)) throw Error("Supply catalogue and complete preview inventory arrays.");
  if (new Set(photographs.map(row => row.storage_path)).size !== photographs.length) throw Error("Duplicate catalogue path.");
  const counts = { missing: 0, valid: 0, stale: 0, failed: 0 };
  let measuredBytes = 0, measured = 0;
  for (const row of photographs) {
    const path = row.storage_path;
    const entry = { path, status: "failed" };
    try {
      const prefix = variantPrefix(path);
      const candidates = variants.filter(v => v.key.startsWith(prefix) && v.key.endsWith("/1200.jpg"));
      if (!row.file && !candidates.length) {
        entry.status = "missing";
        entry.note = "Inventory only; source bytes unavailable.";
      } else {
        const preview = await socialPreview(await readFile(row.file), path, row.sha256);
        if (Number(preview.metadata.sourcewidth) !== row.image_width || Number(preview.metadata.sourceheight) !== row.image_height) {
          throw Error("Catalogue and oriented source dimensions differ.");
        }
        measured++;
        measuredBytes += preview.bytes.length;
        Object.assign(entry, { key: preview.key, sha256: preview.sha256, bytes: preview.bytes.length,
          width: preview.width, height: preview.height, olderVersions: candidates.filter(v => v.key !== preview.key).length });
        const current = candidates.filter(v => v.key === preview.key);
        if (!current.length) entry.status = candidates.length ? "stale" : "missing";
        else {
          const [object] = current;
          if (current.length !== 1 || object.contentEncoding) throw Error("Ambiguous or encoded preview.");
          if (object.metadata?.sourcesha256 !== row.sha256) entry.status = "stale";
          else {
            await verifyPreview(preview, await readFile(object.file), object.contentType, object.metadata);
            entry.status = "valid";
          }
        }
      }
    } catch (error) {
      entry.error = error.code ?? error.message;
    }
    counts[entry.status]++;
    emit(entry);
  }
  return { counts, measured, measuredBytes, estimatedBytes: measured ? Math.round(measuredBytes / measured * photographs.length) : null };
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw Error("Usage: audit-image-previews.mjs LOCAL_SNAPSHOT.json");
  const snapshot = JSON.parse(await readFile(process.argv[2], "utf8"));
  const summary = await auditPreviews(snapshot, row => console.log(JSON.stringify(row)));
  console.log(JSON.stringify({ summary }));
  if (summary.counts.failed) process.exitCode = 1;
}
