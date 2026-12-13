import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { mediaDerivativePath } from "./inventory.ts";
import { parseStagedPhotographObjectKey } from "../r2/objects.ts";

const require = createRequire(import.meta.url);
const source = ts.transpileModule(readFileSync(new URL("../r2/server.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function harness(send) {
  const calls = [];
  class Command { constructor(input) { this.input = input; } }
  const mocks = {
    "server-only": {},
    "@aws-sdk/client-s3": {
      S3Client: class { async send(command) { calls.push(command.input); return send(command.input); } },
      ListObjectsV2Command: Command, DeleteObjectCommand: Command,
    },
    "@aws-sdk/s3-request-presigner": {},
    "./config": { parseR2Configuration: () => ({ stagingBucket: "private-fixture", publishedBucket: "public-fixture" }) },
    "./image-source": { imageDeliverySourceKey: mediaDerivativePath },
    "./objects": { parseStagedPhotographObjectKey },
  };
  const exports = {};
  runInNewContext(source, { exports, require: name => mocks[name] ?? require(name), process: { env: {} }, Error });
  return { ...exports, calls };
}

test("R2 inventory exhausts continuation tokens in both isolated buckets", async () => {
  const h = harness(input => ({
    Contents: [{ Key: `${input.ContinuationToken ?? "first"}.jpg`, Size: 12, LastModified: new Date("2026-12-01"), ETag: "fixture-v1" }],
    IsTruncated: !input.ContinuationToken, NextContinuationToken: input.ContinuationToken ? undefined : "second",
  }));
  const objects = await h.listMediaR2Objects();
  assert.equal(objects.length, 4);
  assert.deepEqual(new Set(objects.map(object => object.store)), new Set(["r2-staging", "r2-published"]));
  for (const bucket of ["private-fixture", "public-fixture"]) {
    assert.deepEqual(h.calls.filter(input => input.Bucket === bucket).map(input => input.ContinuationToken), [undefined, "second"]);
  }
});

test("missing/repeated continuation tokens fail closed rather than reporting a complete inventory", async () => {
  for (const NextContinuationToken of [undefined, "repeated"]) {
    const h = harness(() => ({ IsTruncated: true, NextContinuationToken }));
    await assert.rejects(h.listMediaR2Objects(), /Incomplete media listing/);
    assert.ok(h.calls.length <= 4);
  }
  const incomplete = harness(() => ({ Contents: [] }));
  await assert.rejects(incomplete.listMediaR2Objects(), /Incomplete media listing/);
});

test("existing R2 cleanup removes the deterministic derivative then original and preserves failures for retry", async () => {
  const path = "uploads/00000000-0000-4000-8000-000000000011.jpg";
  const h = harness(() => ({}));
  await h.deleteR2ObjectForCleanup(path);
  assert.deepEqual(h.calls.map(input => [input.Bucket, input.Key]), [
    ["public-fixture", mediaDerivativePath(path)], ["public-fixture", path],
  ]);
  const failed = harness(() => { throw Error("Synthetic partial failure"); });
  await assert.rejects(failed.deleteR2ObjectForCleanup(path), /Synthetic partial failure/);
  assert.equal(failed.calls.length, 1);
  const staged = path.replace("uploads/", "staging/");
  await h.deleteR2ObjectForCleanup(staged);
  assert.equal(h.calls.at(-1).Bucket, "private-fixture");
  assert.equal(h.calls.at(-1).Key, staged);
});
