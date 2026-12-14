// Offline release rehearsal. AWS serialization runs against an in-memory
// request handler, and the three Worker versions use a synthetic live image.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import * as sdk from "@aws-sdk/client-s3";
import sharp from "sharp";
import ts from "typescript";
import * as keys from "../lib/r2/variant-keys.ts";
import * as previews from "../lib/r2/previews.ts";
import { socialPreview } from "../lib/r2/image-variants.ts";
import { imageDeliverySourceKey } from "../lib/r2/image-source.ts";
import { safeMediaPath } from "../lib/media/inventory.ts";
import { reviewedPlan, runPlan } from "./meat-computer-previews.mjs";

const [directory, originals] = process.argv.slice(2);
if (!directory || !originals) throw Error("Expected prepared cloudflare-assets directory and local originals directory.");
const manifest = await readFile(resolve(directory, "preview-pins.json"));
const { pins } = reviewedPlan(manifest, "--check");
for (const invalid of ["--create=7058", "--create=all", "--create=6413,7103", "--apply"]) {
  assert.throws(() => reviewedPlan(manifest, invalid));
}
assert.throws(() => reviewedPlan(Buffer.concat([manifest, Buffer.from(" ")]), "--check"));
const load = async file => (await import(pathToFileURL(resolve(directory, file)))).default;
const candidate = await load("worker.mjs"), canary = await load("rollback-7058.mjs"), fix = await load("rollback-fix.mjs");
const store = new Map(), rows = new Map(), writes = [], deletes = [], journal = [];
let lostAck = true;
const md5 = body => createHash("md5").update(body).digest("base64");
const sourceKey = pin => `uploads/${pin.id}.jpg`;
const previewKey = pin => `${keys.variantPrefix(sourceKey(pin))}${pin.originalHash}/1200.jpg`;
function put(key, bytes, etag, metadata) {
  store.set(key, { bytes, etag, metadata });
}
for (const pin of pins) {
  const filename = `20261017-DSCF${pin.number}.jpg`;
  const path = sourceKey(pin);
  rows.set(pin.id, { id: pin.id, filename, storage_path: path, image_width: pin.width, image_height: pin.height });
  const bytes = await readFile(resolve(originals, filename));
  assert.equal(keys.sha256(bytes), pin.originalHash);
  put(path, bytes, pin.etag, { sourcesha256: pin.originalHash });
  if (pin.number === "7058") {
    const v = await socialPreview(bytes, path, pin.originalHash);
    put(v.key, v.bytes, v.sha256, v.metadata);
  }
}
function response(statusCode, headers = {}, body = "") {
  return { response: { statusCode, headers, body: Readable.from([Buffer.from(body)]) } };
}
const requestHandler = {
  async handle({ method, path, headers, body, query }) {
    assert.ok(path.startsWith("/elliotmairet/"));
    const key = decodeURIComponent(path.slice("/elliotmairet/".length));
    if (query["list-type"] === "2") {
      assert.match(query.prefix, /^__image-variants\/v1\/[0-9a-f]{64}\/$/);
      const entries = [...store].filter(([name]) => name.startsWith(query.prefix));
      const xml = entries.map(([name, item]) => `<Contents><Key>${name}</Key><ETag>"${item.etag}"</ETag></Contents>`).join("");
      return response(200, {}, `<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>${entries.length}</KeyCount>${xml}</ListBucketResult>`);
    }
    const item = store.get(key);
    if (method === "PUT") {
      assert.equal(headers["if-none-match"], "*");
      assert.equal(headers["content-md5"], md5(body));
      assert.equal(headers["content-type"], "image/jpeg");
      assert.equal(headers["cache-control"], "no-cache");
      assert.equal(key, previewKey(pins[writes.length + 1]));
      assert.ok(!item);
      const metadata = Object.fromEntries(Object.entries(headers).filter(([k]) => k.startsWith("x-amz-meta-"))
        .map(([k, v]) => [k.slice(11), v]));
      put(key, body, keys.sha256(body), metadata);
      writes.push(key);
      if (lostAck) { lostAck = false; throw Error("Lost acknowledgement"); }
      return response(200, { etag: `"${keys.sha256(body)}"` });
    }
    if (!item) return response(404, {}, method === "HEAD" ? "" : "<Error><Code>NoSuchKey</Code></Error>");
    const etag = `"${item.etag}"`;
    if (method === "DELETE") {
      assert.equal(headers["if-match"], etag);
      assert.equal(rows.size, 4);
      deletes.push(key);
      store.delete(key);
      return response(204);
    }
    assert.ok(["HEAD", "GET"].includes(method));
    if (method === "GET" && key.startsWith("uploads/")) assert.equal(headers["if-match"], etag);
    return response(200, {
      etag, "content-type": "image/jpeg", "content-length": String(item.bytes.length), "cache-control": "no-cache",
      ...Object.fromEntries(Object.entries(item.metadata).map(([k, v]) => [`x-amz-meta-${k}`, v])),
    }, method === "HEAD" ? "" : item.bytes);
  },
};
class FixtureClient extends sdk.S3Client {
  constructor() {
    super({ endpoint: "https://fixture.invalid", region: "auto", forcePathStyle: true,
      maxAttempts: 1, requestChecksumCalculation: "WHEN_REQUIRED", requestHandler,
      credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" } });
  }
}
const client = new FixtureClient();
const run = action => runPlan(reviewedPlan(manifest, action), client, id => rows.get(id), entry => journal.push(entry));
const object = key => {
  const item = store.get(key);
  return item && { size: item.bytes.length, uploaded: new Date(), etag: item.etag, customMetadata: item.metadata,
    httpMetadata: { contentType: "image/jpeg" } };
};
const env = { ELLIOTMAIRET: {
  head: async key => object(key),
  get: async key => store.has(key) ? { ...object(key), body: new Response(store.get(key).bytes).body } : null,
} };
let status = 200;
globalThis.fetch = async url => {
  assert.equal(url.hostname, "media.dextery.dev");
  return new Response("live", { status, headers: { "Content-Type": "image/jpeg" } });
};
const get = (worker, pin, accept = "image/jpeg", extra = {}) => worker.fetch(new Request(
  `https://images.dextery.dev/elliotmairet/${sourceKey(pin)}?width=1200&quality=82&format=auto`,
  { headers: { accept, ...extra } }), env);

await run("--check");
assert.deepEqual(journal.map(e => e.status), ["valid", "missing", "missing", "missing", "missing"]);
await assert.rejects(run("--create=7103"), /next missing/);
assert.equal(writes.length, 0);
for (const pin of pins.slice(1)) {
  assert.equal(await (await get(candidate, pin)).text(), "live");
  const action = `--create=${pin.number}`;
  if (lostAck) {
    await assert.rejects(run(action), /Lost acknowledgement/);
    assert.equal(journal.at(-1).status, "inspect-before-retry");
    await run("--check");
    await assert.rejects(run(action), /next missing/);
  } else await run(action);
  assert.equal(writes.at(-1), previewKey(pin));
}
assert.deepEqual(writes, pins.slice(1).map(previewKey));
assert.deepEqual(deletes, []);
for (const pin of pins) {
  const r = await get(candidate, pin);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Image-Source"), "stored");
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.equal(keys.sha256(bytes), pin.previewHash);
  const { info } = await sharp(bytes, { failOn: "warning" }).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [1200, Math.floor(pin.height * 1200 / pin.width)]);
  assert.equal((await get(candidate, pin, "*/*", { "if-none-match": r.headers.get("etag") })).status, 304);
  for (status of [429, 524]) {
    assert.equal((await get(candidate, pin, "image/webp,image/*")).headers.get("X-Image-Source"), "stored");
    assert.equal((await get(candidate, pin, "image/webp,image/jpeg;q=0")).status, status);
  }
  status = 200;
  const original = store.get(sourceKey(pin));
  original.metadata.sourcesha256 = "0".repeat(64);
  assert.equal(await (await get(candidate, pin)).text(), "live");
  original.metadata.sourcesha256 = pin.originalHash;
  const old = await get(canary, pin);
  if (pin.number === "7058") assert.equal(keys.sha256(Buffer.from(await old.arrayBuffer())), pin.previewHash);
  else assert.equal(await old.text(), "live");
  assert.equal(await (await get(fix, pin)).text(), "live");
  assert.equal(keys.sha256(original.bytes), pin.originalHash);
  console.log(pin.number, info.width, info.height, bytes.length, "stored, validators, version change and rollback passed");
}

// Exercise actual withdrawal storage helper with the writer switch unset.
const server = {};
const mocks = {
  "server-only": {}, "@aws-sdk/client-s3": { ...sdk, S3Client: FixtureClient }, "@aws-sdk/s3-request-presigner": {},
  "./image-source": { imageDeliverySourceKey }, "./previews": previews, "./variant-keys": keys, "./objects": {},
  "@/lib/media/inventory": { safeMediaPath }, "./config": { parseR2Configuration: () => ({ publishedBucket: "elliotmairet" }) },
};
runInNewContext(ts.transpileModule(await readFile(new URL("../lib/r2/server.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: server, process: { env: {} }, require: name => {
  if (name === "node:crypto") return { createHash };
  assert.ok(Object.hasOwn(mocks, name), name);
  return mocks[name];
} });
const withdrawn = pins[1];
rows.delete(withdrawn.id);
await server.deletePublishedObject(sourceKey(withdrawn));
await server.deletePublishedObject(sourceKey(withdrawn));
assert.deepEqual(deletes, [previewKey(withdrawn), sourceKey(withdrawn)]);
assert.equal((await get(candidate, withdrawn)).status, 404);
assert.equal(store.size, 8);
client.destroy();
console.log("Four ordered creates, lost acknowledgement, no duplicate PUT, conditional withdrawal and retry passed");
