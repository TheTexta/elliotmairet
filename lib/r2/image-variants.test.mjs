import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { createImageVariants } from "./image-variants.ts";

const sha = data => createHash("sha256").update(data).digest("hex");
const path = "uploads/été 1.JPG";

test("stored JPEGs decode, honor EXIF, remove metadata, and match the Worker and social size contracts", async () => {
  const input = await sharp({ create: { width: 901, height: 1311, channels: 3, background: "red" } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const checksum = sha(input);
  const sizes = [];
  for await (const variant of createImageVariants(input, path, checksum, true)) {
    const size = Number(variant.metadata.variantwidth);
    sizes.push(size);
    assert.equal(variant.key, `__image-variants/v1/${sha(path)}/${checksum}/${size}.jpg`);
    assert.equal(variant.metadata.sourcesha256, checksum);
    assert.equal(sha(variant.bytes), variant.sha256);
    assert.equal(variant.contentType, "image/jpeg");
    const image = sharp(variant.bytes, { failOn: "warning" });
    const metadata = await image.metadata();
    assert.equal(metadata.format, "jpeg");
    assert.equal(metadata.exif, undefined);
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, Math.min(size, 1311));
    assert.equal(info.height, Math.floor(901 * info.width / 1311));
    assert.ok(data[0] > 245 && data[1] < 10);
  }
  assert.deepEqual(sizes, [128, 320, 640, 1200, 2048, 3200, 5120]);
  assert.equal(sha(input), checksum);
});

test("a mismatched original, disguised format or staging path cannot produce a manifest", async () => {
  const png = await sharp({ create: { width: 16, height: 8, channels: 3, background: "red" } }).png().toBuffer();
  await assert.rejects(createImageVariants(png, path, "0".repeat(64)).next(), /checksum/);
  await assert.rejects(createImageVariants(png, path, sha(png)).next(), /format/);
  for (const key of ["staging/a.jpg", "uploads/incoming/a.jpg", "__image-sources/a.jpg", "uploads/../a.jpg"]) {
    await assert.rejects(createImageVariants(png, key, sha(png)).next(), /published/);
  }
});
