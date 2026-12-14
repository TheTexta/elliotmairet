import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { auditPreviews } from "../../scripts/audit-image-previews.mjs";
import { reconcilePreview } from "./previews.ts";
import { sha256, variantPrefix } from "./variant-keys.ts";

const path = "uploads/fixture.jpg";
const jpeg = color => sharp({ create: { width: 1600, height: 900, channels: 3, background: color } }).jpeg().toBuffer();
const first = await jpeg("red"), second = await jpeg("blue");
const upload = bytes => ({ bytes, sha256: sha256(bytes) });
const key = bytes => `${variantPrefix(path)}${sha256(bytes)}/1200.jpg`;

function fixture() {
  const objects = new Map(), writes = [], hooks = {};
  const replace = bytes => objects.set(path, {
    ETag: `"${sha256(bytes)}"`, ContentType: "image/jpeg", Metadata: { sourcesha256: sha256(bytes) }, bytes,
  });
  replace(first);
  const client = { async send(command) {
    const { Bucket, Key, IfMatch, IfNoneMatch, Body, ContentType, Metadata, CacheControl } = command.input;
    assert.equal(Bucket, "elliotmairet");
    const item = objects.get(Key);
    if ((IfMatch && IfMatch !== item?.ETag) || (IfNoneMatch === "*" && item)) throw Error("Precondition failed");
    switch (command.constructor.name) {
      case "ListObjectsV2Command":
        return { IsTruncated: false, Contents: [...objects].filter(([key]) => key.startsWith(command.input.Prefix))
          .map(([Key, item]) => ({ Key, ETag: item.ETag })), ...hooks.inventory };
      case "GetObjectCommand":
      case "HeadObjectCommand":
        if (!item) throw Object.assign(Error("Missing"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
        return { ...item, ContentLength: item.bytes.length, Body: { transformToByteArray: () => item.bytes, destroy() {} } };
      case "PutObjectCommand": {
        assert.ok(Key.startsWith(variantPrefix(path)));
        assert.ok(item ? IfMatch === item.ETag : IfNoneMatch === "*");
        const ETag = `"${sha256(Body)}"`;
        objects.set(Key, { ETag, bytes: Buffer.from(Body), Metadata, ContentType, CacheControl });
        writes.push(Key);
        await hooks.put?.(Key);
        return { ETag };
      }
      case "DeleteObjectCommand":
        assert.ok(Key.startsWith(variantPrefix(path)) && IfMatch);
        objects.delete(Key);
        return {};
      default: assert.fail("Unexpected storage operation");
    }
  } };
  const run = uploaded => reconcilePreview(client, "elliotmairet", path, async () => !hooks.withdrawn, uploaded);
  return { client, run, objects, writes, hooks, replace };
}

test("reviewed check/create stops on drift, truncated inventories, damaged existing objects and stale versions", async () => {
  const f = fixture();
  await f.run();
  const preview = f.objects.get(key(first));
  const pin = { id: "fixture", originalHash: sha256(first), bytes: first.length, etag: sha256(first),
    width: 1600, height: 900, previewHash: sha256(preview.bytes), previewBytes: preview.bytes.length };
  const run = (mode, changes = {}) => reconcilePreview(f.client, "elliotmairet", path, async () => true, undefined, { ...pin, mode, ...changes });
  f.objects.delete(key(first));
  f.writes.length = 0;
  assert.equal(await run("check"), "missing");
  for (const changes of [{ id: "other" }, { width: 123 }, { previewHash: "changed" }, { etag: "changed" }]) {
    await assert.rejects(run("create", changes), /reviewed/i);
  }
  f.hooks.inventory = { IsTruncated: true };
  await assert.rejects(run("create"), /incomplete/i);
  f.hooks.inventory = { KeyCount: 1 };
  await assert.rejects(run("create"), /incomplete/i);
  delete f.hooks.inventory;
  f.objects.set(key(second), preview);
  await assert.rejects(run("create"), /Unexpected preview/);
  f.objects.delete(key(second));
  assert.deepEqual(f.writes, []);
  f.hooks.put = () => { throw Error("Lost acknowledgement"); };
  await assert.rejects(run("create"), /Lost acknowledgement/);
  assert.equal(await run("check"), "valid");
  assert.equal(await run("create"), "valid");
  f.objects.get(key(first)).CacheControl = "public";
  await assert.rejects(run("create"), /separate review/);
  assert.deepEqual(f.writes, [key(first)]);
});

test("one 1200 preview per version, replay uses published bytes and repairs corrupt content conditionally", async () => {
  const f = fixture();
  assert.equal(await f.run(upload(first)), "created");
  assert.equal(await f.run(), "valid");
  assert.deepEqual(f.writes, [key(first)]);
  const object = f.objects.get(key(first));
  assert.equal(object.Metadata.variantsha256, sha256(object.bytes));
  const decoded = await sharp(object.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([decoded.info.width, decoded.info.height], [1200, 675]);
  object.bytes[50] ^= 1;
  assert.equal(await f.run(), "repaired");
  f.objects.get(key(first)).Metadata.sourcesha256 = sha256(second);
  assert.equal(await f.run(), "repaired");
  assert.equal(f.objects.get(path).bytes, first);
});

test("an older in-flight job cannot replace or delete the new version", async () => {
  const f = fixture();
  f.hooks.put = async () => {
    delete f.hooks.put;
    f.replace(second);
    assert.equal(await f.run(upload(second)), "created");
  };
  await assert.rejects(f.run(upload(first)), /changed during/);
  await assert.rejects(f.run(upload(first)), /Unverified/);
  assert.deepEqual([...f.objects.keys()], [path, key(second)]);
  assert.equal(await f.run(), "valid");
});

test("withdrawal racing with promotion compensates only its own key; bad read-back remains retryable", async () => {
  const f = fixture();
  f.hooks.put = () => { f.hooks.withdrawn = true; };
  await assert.rejects(f.run(), /changed during/);
  assert.deepEqual([...f.objects.keys()], [path]);
  f.hooks.withdrawn = false;
  f.hooks.put = k => { f.objects.get(k).bytes[30] ^= 1; };
  await assert.rejects(f.run(), /read-back/);
  delete f.hooks.put;
  assert.equal(await f.run(), "repaired");
});

test("no writes for other buckets, private paths, withdrawn rows or invalid source metadata", async () => {
  const f = fixture();
  for (const [bucket, source] of [["other", path], ["elliotmairet", "staging/photo.jpg"]]) {
    await assert.rejects(reconcilePreview(f.client, bucket, source, async () => true), /target/);
  }
  f.hooks.withdrawn = true;
  await assert.rejects(f.run(), /Unverified/);
  f.hooks.withdrawn = false;
  f.objects.get(path).Metadata.sourcesha256 = sha256(second);
  await assert.rejects(f.run(), /checksum/);
  assert.equal(f.writes.length, 0);
});

test("offline audit distinguishes missing, stale, verified and corrupt previews on each restart", async t => {
  const dir = await mkdtemp(join(tmpdir(), "preview-audit-"));
  t.after(() => rm(dir, { recursive: true }));
  const f = fixture();
  await f.run();
  const object = f.objects.get(key(first));
  const file = join(dir, "original.jpg"), preview = join(dir, "preview.jpg");
  await writeFile(file, first);
  await writeFile(preview, object.bytes);
  const snapshot = {
    photographs: [{ file, sha256: sha256(first), storage_path: path, image_width: 1600, image_height: 900 }],
    variants: [],
  };
  const run = async expected => {
    const entries = [];
    const summary = await auditPreviews(snapshot, entry => entries.push(entry));
    assert.equal(summary.counts[expected], 1);
    assert.equal(summary.estimatedBytes, object.bytes.length);
    assert.equal(entries[0].status, expected);
  };
  await run("missing");
  snapshot.variants.push({ key: key(second), contentType: object.ContentType, metadata: object.Metadata, file: preview });
  await run("stale");
  snapshot.variants[0].key = key(first);
  await run("valid");
  await writeFile(preview, "bad");
  await run("failed");
});
