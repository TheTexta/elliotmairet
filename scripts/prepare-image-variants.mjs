// Local-only review of one verified original; no credentials, R2 or CMS writes.
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createImageVariants } from "../lib/r2/image-variants.ts";

const [file, storagePath, sourceSha256, mode] = process.argv.slice(2);
if (!file || !storagePath || !/^[a-f0-9]{64}$/.test(sourceSha256 ?? "") || (mode && mode !== "--all-widths")) {
  throw new Error("Usage: node --experimental-strip-types scripts/prepare-image-variants.mjs FILE STORAGE_PATH SOURCE_SHA256 [--all-widths]");
}
const original = await readFile(file);
await mkdir("build", { recursive: true });
const dir = await mkdtemp("build/image-variants-");
const variants = [];
for await (const { bytes, ...record } of createImageVariants(original, storagePath, sourceSha256, mode === "--all-widths")) {
  const name = `${record.metadata.variantwidth}.jpg`;
  await writeFile(`${dir}/${name}`, bytes, { flag: "wx" });
  variants.push({ ...record, file: name, size: bytes.length });
}
// Only a complete set has a manifest.
await writeFile(`${dir}/manifest.json`, JSON.stringify({ storagePath, variants }, null, 2), { flag: "wx" });
console.log(`${dir}/manifest.json`);
