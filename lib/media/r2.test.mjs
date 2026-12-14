import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { buildMediaInventory, mediaDerivativePath, safeMediaPath } from "./inventory.ts";
import { parseStagedPhotographObjectKey } from "../r2/objects.ts";
import * as variantKeys from "../r2/variant-keys.ts";
import * as previews from "../r2/previews.ts";

const require = createRequire(import.meta.url);
const source = ts.transpileModule(readFileSync(new URL("../r2/server.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function harness(send) {
  const calls = [], events = [], clients = [];
  let config = { endpoint: "https://fixture-account.r2.cloudflarestorage.com", publishedBucket: "elliotmairet", stagingBucket: "private-fixture" };
  const command = operation => class { constructor(input) { this.input = input; this.operation = operation; } };
  const mocks = {
    "server-only": {},
    "@aws-sdk/client-s3": {
      S3Client: class {
        constructor(options) { this.options = options; clients.push(this); }
        async send(command) {
          calls.push(command.input);
          const op = command.operation ?? (command.constructor.name === "ListObjectsV2Command" ? "list" : "unknown");
          events.push({ operation: op, input: command.input, endpoint: this.options.endpoint });
          return send(command.input, op, this.options);
        }
        destroy() { this.destroyed = true; }
      },
      ListObjectsV2Command: command("list"), DeleteObjectCommand: command("delete"), HeadObjectCommand: command("head"),
    },
    "@aws-sdk/s3-request-presigner": {},
    "./config": { parseR2Configuration: () => ({ ...config }) },
    "./variant-keys": variantKeys, "./previews": previews,
    "@/lib/media/inventory": { safeMediaPath },
    "./image-source": { imageDeliverySourceKey: mediaDerivativePath },
    "./objects": { parseStagedPhotographObjectKey },
  };
  const exports = {};
  runInNewContext(source, { exports, require: name => mocks[name] ?? require(name), process: { env: {} }, Error });
  return { ...exports, calls, events, clients, changeConfig: patch => { config = { ...config, ...patch }; } };
}

test("R2 inventory exhausts continuation tokens in both isolated buckets", async () => {
  const h = harness(input => ({
    Contents: [{ Key: `${input.ContinuationToken ?? "first"}.jpg`, Size: 12, LastModified: new Date("2026-12-01"), ETag: "fixture-v1" }],
    IsTruncated: !input.ContinuationToken, NextContinuationToken: input.ContinuationToken ? undefined : "second",
  }));
  const { objects, scopes } = await h.listMediaR2Inventory();
  assert.equal(objects.length, 4);
  assert.deepEqual(new Set(objects.map(object => object.store)), new Set(["r2-staging", "r2-published"]));
  for (const bucket of ["private-fixture", "elliotmairet"]) {
    assert.deepEqual(h.calls.filter(input => input.Bucket === bucket).map(input => input.ContinuationToken), [undefined, "second"]);
  }
  assert.match(scopes["r2-published"], /^[a-f0-9]{64}$/);
  assert.notEqual(scopes["r2-published"], scopes["r2-staging"]);
  assert.equal(h.clients[0].destroyed, true);
});

test("missing/repeated continuation tokens fail closed rather than reporting a complete inventory", async () => {
  for (const NextContinuationToken of [undefined, "repeated"]) {
    const h = harness(() => ({ IsTruncated: true, NextContinuationToken }));
    await assert.rejects(h.listMediaR2Inventory(), /Incomplete media listing/);
    assert.ok(h.calls.length <= 4);
  }
  const incomplete = harness(() => ({ Contents: [] }));
  await assert.rejects(incomplete.listMediaR2Inventory(), /Incomplete media listing/);
});

test("existing R2 cleanup removes the deterministic derivative then original and preserves failures for retry", async () => {
  const path = "uploads/00000000-0000-4000-8000-000000000011.jpg";
  const preview = `${variantKeys.variantPrefix(path)}${"b".repeat(64)}/1200.jpg`;
  const { h, state } = await reviewedFixture({ present: [path, mediaDerivativePath(path), preview] });
  await h.deleteR2ObjectForCleanup(path);
  assert.equal(state.size, 0);
  assert.deepEqual(h.events.filter(e => e.operation === "delete").map(({input}) => [input.Key, input.IfMatch]), [
    [preview, '"fixture-2"'], [mediaDerivativePath(path), '"fixture-1"'], [path, '"fixture-0"'],
  ]);
  const failed = harness(() => { throw Error("Synthetic partial failure"); });
  await assert.rejects(failed.deleteR2ObjectForCleanup(path), /Synthetic partial failure/);
  assert.equal(failed.calls.length, 1);
  const staged = path.replace("uploads/", "staging/");
  const privateStore = harness(() => ({}));
  await privateStore.deleteR2ObjectForCleanup(staged);
  assert.equal(privateStore.calls.at(-1).Bucket, "private-fixture");
  assert.equal(privateStore.calls.at(-1).Key, staged);
});

const id = "00000000-0000-4000-8000-000000000011";
const path = `uploads/${id}.jpg`, derivative = mediaDerivativePath(path), date = "2026-12-01T00:00:00.000Z";
const absent = () => Object.assign(Error("Synthetic not found"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
const conditionalFailure = () => Object.assign(Error("Synthetic precondition failed"), { $metadata: { httpStatusCode: 412 } });
async function reviewedFixture({ present = [path, derivative], staged = false } = {}) {
  const root = staged ? `staging/${id}.jpg` : path;
  const bucket = staged ? "private-fixture" : "elliotmairet";
  const state = new Map((staged ? [root] : present).map((key, i) => [key, { ETag: `"fixture-${i}"`, ContentLength: 2000 + i, LastModified: new Date(date) }]));
  const heads = new Map(), hooks = {};
  const h = harness(async (input, operation, options) => {
    if (operation === "list") return {
      IsTruncated: false,
      Contents: input.Bucket === bucket ? [...state].filter(([key]) => key.startsWith(input.Prefix ?? "")).map(([Key, object]) => ({
        Key, ETag: object.ETag, Size: object.ContentLength, LastModified: object.LastModified,
      })) : [],
    };
    assert.equal(input.Bucket, bucket, "Never cross published/staging buckets");
    if (operation === "head") {
      const count = (heads.get(input.Key) ?? 0) + 1; heads.set(input.Key, count);
      await hooks.head?.(input.Key, count, options);
      const object = state.get(input.Key);
      if (!object) throw absent();
      return { ...object };
    }
    assert.equal(operation, "delete");
    await hooks.beforeDelete?.(input);
    const object = state.get(input.Key);
    if (input.IfMatch && (!object || object.ETag !== input.IfMatch)) throw conditionalFailure();
    if (!hooks.keepObjects) state.delete(input.Key);
    await hooks.afterDelete?.(input);
    return {};
  });
  const inventory = await h.listMediaR2Inventory();
  const item = buildMediaInventory({ photographs: [], jobs: [{
    photograph_id: id, storage_path: root, storage_provider: "r2", operation: "upload", not_before: date, updated_at: date,
  }] }, inventory.objects, [], inventory.scopes).items[0];
  assert.equal(item.status, "unused");
  h.calls.length = 0; h.events.length = 0;
  return { h, item, state, hooks, heads };
}
function cleanupHarness(h, { ready = "r2", readinessError, resolveError } = {}) {
  const rpc = [], trace = [];
  const serverSource = ts.transpileModule(readFileSync(new URL("./server.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {}, mocks = {
    "server-only": {}, "@/lib/photographs/config": {},
    "@/lib/r2/server": { deleteReviewedR2Media: async item => { trace.push("storage"); await h.deleteReviewedR2Media(item); trace.push("absence-verified"); } },
    "./inventory": {},
  };
  runInNewContext(serverSource, { exports, Error, require: name => mocks[name] ?? require(name) });
  const supabase = { rpc: async name => {
    rpc.push(name); trace.push(name);
    if (name === "begin_storage_cleanup_job") return { data: ready, error: readinessError };
    assert.equal(name, "resolve_storage_cleanup_job");
    return { error: resolveError };
  } };
  return { rpc, trace, run: item => exports.cleanupReviewedR2Media(supabase, item) };
}

test("withdrawal retry inventories remaining versions after a lost DELETE response, even with writes disabled", async () => {
  const keys = ["a", "b"].map(c => `${variantKeys.variantPrefix(path)}${c.repeat(64)}/1200.jpg`);
  const { h, state, hooks } = await reviewedFixture({ present: [path, derivative, ...keys] });
  hooks.afterDelete = () => { throw Error("Timeout"); };
  await assert.rejects(h.deletePublishedObject(path), /Timeout/);
  assert.deepEqual([...state.keys()], [path, derivative, keys[1]]);
  delete hooks.afterDelete;
  await h.deleteR2ObjectForCleanup(path);
  assert.equal(state.size, 0);
  assert.deepEqual(h.events.filter(e => e.operation === "delete").map(e => e.input.Key), [...keys, derivative, path]);
});

test("maintenance stops before the original if a preview persists or its source changes", async () => {
  const preview = `${variantKeys.variantPrefix(path)}${"b".repeat(64)}/1200.jpg`;
  for (const mode of ["persist", "replace", "wildcard"]) {
    const { h, state, hooks } = await reviewedFixture({ present: [path, preview] });
    if (mode === "persist") hooks.keepObjects = true;
    if (mode === "replace") hooks.afterDelete = () => { state.get(path).ETag = '"replacement"'; };
    if (mode === "wildcard") state.get(path).ETag = "*";
    await assert.rejects(h.deletePublishedObject(path), /absence|version/i);
    assert.ok(state.has(path));
    assert.equal(h.events.filter(e => e.operation === "delete").length, mode === "wildcard" ? 0 : 1);
  }
});

test("Media uses exact reviewed ETags, deletes derivative first and verifies both keys absent before resolution", async () => {
  const { h, item, state } = await reviewedFixture();
  const cleanup = cleanupHarness(h);
  await cleanup.run(item);
  assert.equal(state.size, 0);
  assert.deepEqual(h.events.filter(event => event.operation === "delete").map(({ input }) => [input.Key, input.IfMatch]), [
    [derivative, '"fixture-1"'], [path, '"fixture-0"'],
  ]);
  assert.deepEqual(h.events.slice(-2).map(({ operation, input }) => [operation, input.Key]), [["head", derivative], ["head", path]]);
  assert.deepEqual(cleanup.trace, ["begin_storage_cleanup_job", "storage", "absence-verified", "resolve_storage_cleanup_job"]);
  assert.equal(h.clients.at(-1).options.maxAttempts, 1, "No SDK automatic deletion retries");
  assert.equal(h.clients.at(-1).destroyed, true);
});

test("Media never issues DELETE for an absent reviewed key, including empty manifests", async () => {
  for (const present of [[path], [derivative], []]) {
    const { h, item } = await reviewedFixture({ present });
    await cleanupHarness(h).run(item);
    assert.deepEqual(h.events.filter(event => event.operation === "delete").map(event => event.input.Key).sort(), [...present].sort());
    assert.equal(h.events.filter(event => event.operation === "head").length >= 4, true, "Both expected paths are checked before and after cleanup");
  }
});

test("review binds all source versions; a new preview invalidates review and orphan/foreign paths cannot be removed", async () => {
  const prefix = variantKeys.variantPrefix(path);
  const keys = ["a", "b"].map(c => `${prefix}${c.repeat(64)}/1200.jpg`);
  const { h, item, state } = await reviewedFixture({ present: [path, ...keys] });
  assert.deepEqual(item.files.map(file => file.path), [path, ...keys]);
  const late = `${prefix}${"c".repeat(64)}/1200.jpg`;
  state.set(late, { ...state.get(path) });
  await assert.rejects(h.deleteReviewedR2Media(item), /manifest changed/);
  assert.equal(h.events.some(e => e.operation === "delete"), false);
  state.delete(late);
  await h.deleteReviewedR2Media(item);
  assert.deepEqual(h.events.filter(e => e.operation === "delete").map(e => e.input.Key), [...keys, path]);
  await assert.rejects(h.deleteR2ObjectForCleanup(keys[0]), /Unverified/);
  h.changeConfig({ publishedBucket: "another-project" });
  await assert.rejects(h.deleteR2ObjectForCleanup(path), /Unverified/);
});

test("new, missing or changed keys after review fail preflight before any delete/resolution", async () => {
  for (const mutate of [
    fixture => fixture.state.set(derivative, { ETag: '"new-source"', ContentLength: 100, LastModified: new Date(date) }),
    fixture => fixture.state.delete(path),
    fixture => fixture.state.set(path, { ...fixture.state.get(path), ETag: '"replacement"' }),
    fixture => fixture.state.set(path, { ...fixture.state.get(path), ContentLength: 99 }),
    fixture => fixture.state.set(path, { ...fixture.state.get(path), LastModified: new Date("2026-12-02") }),
  ]) {
    const fixture = await reviewedFixture({ present: [path] });
    mutate(fixture);
    const cleanup = cleanupHarness(fixture.h);
    await assert.rejects(cleanup.run(fixture.item), /manifest changed/);
    assert.equal(fixture.h.events.some(event => event.operation === "delete"), false);
    assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
  }
});

test("a reviewed key disappearing immediately before its delete receives no DELETE", async () => {
  const { h, item, state, hooks } = await reviewedFixture({ present: [path] });
  hooks.head = (key, count) => { if (key === path && count === 2) state.delete(key); };
  const cleanup = cleanupHarness(h);
  await assert.rejects(cleanup.run(item), /changed before removal/);
  assert.equal(h.events.some(event => event.operation === "delete"), false);
  assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
});

test("IfMatch protects against replacement between HEAD and DELETE; no fallback or retry resolves the job", async () => {
  const { h, item, state, hooks } = await reviewedFixture();
  hooks.beforeDelete = input => { state.set(input.Key, { ...state.get(input.Key), ETag: '"replacement"' }); };
  const cleanup = cleanupHarness(h);
  await assert.rejects(cleanup.run(item), /precondition failed/);
  assert.equal(state.size, 2);
  assert.equal(state.get(derivative).ETag, '"replacement"');
  assert.equal(h.events.filter(event => event.operation === "delete").length, 1);
  assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
});

test("unverified absence, read denial, reappearing files and uncertain writes retain cleanup without retries", async () => {
  for (const mode of ["still-present", "verify-denied", "preflight-denied", "missing-bucket", "unclassified-404", "reappeared", "ambiguous-write", "conditional-unsupported"]) {
    const { h, item, state, hooks } = await reviewedFixture();
    if (mode === "still-present") hooks.keepObjects = true;
    if (mode === "preflight-denied") hooks.head = () => { throw Object.assign(Error("Read denied"), { $metadata: { httpStatusCode: 403 } }); };
    if (mode === "verify-denied") hooks.head = (key, count) => { if (count === 3) throw Object.assign(Error("Verification denied"), { $metadata: { httpStatusCode: 403 } }); };
    if (mode === "missing-bucket" || mode === "unclassified-404") hooks.head = (key, count) => {
      if (count === 3) throw Object.assign(Error("Unverified 404"), {
        name: mode === "missing-bucket" ? "NotFound" : "UnknownError",
        Code: mode === "missing-bucket" ? "NoSuchBucket" : undefined,
        $metadata: { httpStatusCode: 404 },
      });
    };
    if (mode === "reappeared") hooks.afterDelete = input => { if (input.Key === path) state.set(derivative, { ETag: '"new-source"', ContentLength: 99, LastModified: new Date(date) }); };
    if (mode === "ambiguous-write") hooks.afterDelete = () => { throw Error("Unknown write outcome"); };
    if (mode === "conditional-unsupported") hooks.beforeDelete = () => { throw Object.assign(Error("Conditional delete unsupported"), { $metadata: { httpStatusCode: 501 } }); };
    const cleanup = cleanupHarness(h);
    await assert.rejects(cleanup.run(item), undefined, mode);
    assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"], mode);
    assert.ok(h.events.filter(event => event.operation === "delete").length <= 2, "Only reviewed conditional requests, never a blind retry");
    assert.ok(h.events.filter(event => event.operation === "delete").every(event => event.input.IfMatch), mode);
  }
});

test("an initially absent derivative appearing after deletion is not removed and prevents resolution", async () => {
  const { h, item, state, hooks } = await reviewedFixture({ present: [path] });
  hooks.afterDelete = () => state.set(derivative, { ETag: '"new-source"', ContentLength: 99, LastModified: new Date(date) });
  const cleanup = cleanupHarness(h);
  await assert.rejects(cleanup.run(item), /absence could not be verified/);
  assert.deepEqual(h.events.filter(event => event.operation === "delete").map(event => event.input.Key), [path]);
  assert.equal(state.get(derivative).ETag, '"new-source"');
  assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
});

test("bucket/account changes invalidate review even with identical object keys and ETags", async () => {
  for (const patch of [{ publishedBucket: "different-bucket" }, { endpoint: "https://other-account.r2.cloudflarestorage.com" }]) {
    for (const present of [[path, derivative], []]) {
      const { h, item } = await reviewedFixture({ present });
      h.changeConfig(patch);
      const cleanup = cleanupHarness(h);
      await assert.rejects(cleanup.run(item), /storage target could not be verified/);
      assert.equal(h.events.length, 0, "No storage request against a changed target");
      assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
    }
  }
});

test("scope hashes track real bucket/account and Media ignores a previously cached legacy client", async () => {
  const h = harness((_input, operation) => operation === "list" ? { IsTruncated: false } : {});
  await h.deleteStagedObject(`staging/${id}.jpg`); // Warm the cached client.
  const original = await h.listMediaR2Inventory();
  h.changeConfig({ endpoint: "https://other-account.r2.cloudflarestorage.com", publishedBucket: "other-published" });
  const changed = await h.listMediaR2Inventory();
  assert.notEqual(original.scopes["r2-published"], changed.scopes["r2-published"]);
  assert.equal(h.events.at(-1).endpoint, "https://other-account.r2.cloudflarestorage.com");
  const fixture = await reviewedFixture();
  await fixture.h.deleteR2ObjectForCleanup("legacy-key.jpg");
  fixture.h.changeConfig({ endpoint: "https://other-account.r2.cloudflarestorage.com" });
  const inventory = await fixture.h.listMediaR2Inventory();
  const reviewed = buildMediaInventory({ photographs: [], jobs: [fixture.item.job] }, inventory.objects, [], inventory.scopes).items[0];
  fixture.h.events.length = 0;
  await cleanupHarness(fixture.h).run(reviewed);
  assert.ok(fixture.h.events.every(event => event.endpoint === "https://other-account.r2.cloudflarestorage.com"), "HEAD and DELETE use the newly reviewed account, not the cached maintenance client");
});

test("mid-operation target changes never redirect a conditional delete or resolve cleanup", async () => {
  for (const countToChange of [2, 3]) {
    const { h, item, hooks } = await reviewedFixture();
    hooks.head = (key, count) => { if (key === path && count === countToChange) h.changeConfig({ publishedBucket: "other-published" }); };
    const cleanup = cleanupHarness(h);
    await assert.rejects(cleanup.run(item), /target changed/);
    assert.ok(h.events.every(event => event.input.Bucket === "elliotmairet"));
    assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
  }
});

test("private staging cleanup checks and conditionally deletes only its reviewed staged original", async () => {
  const { h, item } = await reviewedFixture({ staged: true });
  await cleanupHarness(h).run(item);
  assert.deepEqual(h.events.filter(event => event.operation === "delete").map(event => [event.input.Bucket, event.input.Key, event.input.IfMatch]), [
    ["private-fixture", `staging/${id}.jpg`, '"fixture-0"'],
  ]);
});

test("provider/readiness errors prevent storage; failed resolution is not reported as success", async () => {
  for (const options of [{ ready: null }, { ready: true }, { ready: "supabase" }, { readinessError: { code: "denied" } }]) {
    const { h, item } = await reviewedFixture();
    const cleanup = cleanupHarness(h, options);
    await assert.rejects(cleanup.run(item), /reservation or provider changed/);
    assert.equal(h.events.length, 0);
    assert.deepEqual(cleanup.rpc, ["begin_storage_cleanup_job"]);
  }
  const { h, item } = await reviewedFixture();
  const failed = cleanupHarness(h, { resolveError: { code: "denied" } });
  await assert.rejects(failed.run(item), /resolution could not be confirmed/);
  assert.deepEqual(failed.rpc, ["begin_storage_cleanup_job", "resolve_storage_cleanup_job"]);
});

test("mixed-store, extra-path and invalid ETag manifests never issue storage commands", async () => {
  for (const mutate of [
    item => item.files.push({ ...item.files[0] }),
    item => { item.files[0].path = "unreviewed.jpg"; },
    item => { item.files[0].store = "r2-staging"; },
    item => { item.files[0].version = "*"; },
  ]) {
    const { h, item } = await reviewedFixture();
    mutate(item);
    await assert.rejects(h.deleteReviewedR2Media(item), /manifest could not be verified/);
    assert.equal(h.events.length, 0);
  }
});
