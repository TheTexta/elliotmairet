import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { catalogue, expectedBody, explore, keys, publish, versions, withdraw } from "./model.mjs";

const require = createRequire(import.meta.url);
const read = name => readFileSync(name, "utf8");
const pins = JSON.parse(read(new URL("coverage.json", import.meta.url)));
const migrations = "supabase/migrations/";
const drift = Object.keys(pins).filter(file =>
  !existsSync(file) || createHash("sha256").update(read(file)).digest("hex") !== pins[file]);
for (const name of readdirSync(migrations)) {
  const file = migrations + name;
  if (name.endsWith(".sql") && !(file in pins) && /photograph|photo_palette|photo_oklab/i.test(read(file))) {
    drift.push(file);
  }
}
if (drift.length) console.error("DRIFT: review before trusting the model:", drift);

function load(file, bindings, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(source, { ...globals, exports, require(name) {
    assert.ok(Object.hasOwn(bindings, name), `unexpected dependency ${name}`);
    return bindings[name];
  } });
  return exports;
}

const tagModule = load("lib/cache-tags.ts", {});
const colours = load("lib/photographs/colour.ts", {});
const snapshot = load("lib/photographs/catalogue-snapshot.ts", { "./colour.ts": colours });
const invalidated = new Set();
const invalidation = load("lib/cache-invalidation.ts", {
  "./cache-tags": tagModule,
  "next/cache": {
    revalidatePath() {},
    revalidateTag(tag, options) {
      assert.equal(options.expire, 0);
      invalidated.add(tag);
    },
  },
});
invalidation.invalidatePhotographsAndPalettes();
for (const tag of [tagModule.cacheTags.photographCatalogue, tagModule.cacheTags.palettes]) {
  assert.ok(invalidated.has(tag), `missing catalogue eviction: ${tag}`);
}
const react = require("react");
const supabase = require("@supabase/supabase-js");
globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { unstable_cache } = require("next/dist/server/web/spec-extension/unstable-cache");
const { IncrementalCache } = require("next/dist/server/lib/incremental-cache");
const FileSystemCache = require("next/dist/server/lib/incremental-cache/file-system-cache").default;
const incrementalCache = new IncrementalCache({
  CurCacheHandler: FileSystemCache, flushToDisk: false, maxMemoryCacheSize: 1024 * 1024,
  serverDistDir: "fixture", requestHeaders: {}, previewProps: { previewModeId: "fixture" },
});

function rpcRows(k, photos, ranks = photos) {
  if (photos === null) return [];
  const colours = new Map(catalogue(ranks));
  return catalogue(photos).map(([id], sort_order) => ({
    id, sort_order, filename: `${id}.jpg`, storage_path: `uploads/${id}.jpg`, image_width: 900, image_height: 600,
    title: null, alt_text: null, captured_at: null, updated_at: "2026-12-26T00:00:00Z",
    description: null, caption_mode: "description", custom_caption: null, text_revision: 0,
    palette: k ? (colours.get(id) ?? []).map((hex, i) => ({
      photograph_id: id, rank: i + 1, hex, weight: i ? 0.25 : 0.75,
      ...(id === "A" ? { lab_l: 50, lab_a: 3, lab_b: -4 } :
        { oklab_l: Number(hex.at(-1)) / 10, oklab_a: 0.1, oklab_b: -0.2 }),
    })) : [],
  }));
}

function body(result) {
  return JSON.stringify(result.map(photo => [photo.id, (photo.palette ?? []).map(colour => colour.hex)]));
}

function projectedBody(result, rows) {
  assert.ok(Array.isArray(result), "public query must still return an array");
  for (const [index, photo] of result.entries()) {
    assert.equal(photo.filename, `${photo.id}.jpg`);
    assert.equal(photo.storagePath, `uploads/${photo.id}.jpg`);
    assert.equal(photo.id, rows[index]?.id, "changed catalogue order or membership");
    for (const [i, colour] of (photo.palette ?? []).entries()) {
      assert.equal(colour.photographId, photo.id);
      assert.equal(colour.rank, i + 1);
      assert.equal(colour.featureSpace, photo.id === "A" ? "cielab" : "oklab");
      const rank = rows[index].palette[i];
      assert.deepEqual([colour.lightness, colour.axisA, colour.axisB, colour.weight],
        [rank.oklab_l ?? rank.lab_l, rank.oklab_a ?? rank.lab_a, rank.oklab_b ?? rank.lab_b, rank.weight]);
    }
  }
  return body(result);
}

let nextRevision = 9007199254740993n;
function fixture(cacheMode) {
  const start = nextRevision;
  nextRevision += 100n;
  let revision = start;
  let current = 0;
  const calls = [];
  const scopes = [];
  const hooks = {};
  const fetchRpc = async (url, options) => {
    assert.equal(options.cache, "no-store", "RPC transport must not reuse HTTP data");
    const path = new URL(url).pathname;
    const args = JSON.parse(options.body ?? "{}");
    const sampledRevision = String(revision);
    if (path === "/rest/v1/rpc/photograph_catalogue_revision") {
      calls.push(["revision", sampledRevision]);
      hooks.afterRevision?.();
      return Response.json(sampledRevision);
    }
    const includePalettes = args.include_palettes;
    assert.equal(typeof includePalettes, "boolean");
    if (path === "/rest/v1/rpc/photograph_catalogue_snapshot") {
      calls.push(["direct", includePalettes]);
      if (hooks.storageChanged?.()) return Response.json({ changed: true });
      return Response.json(rpcRows(includePalettes, current, hooks.rankBody ?? current));
    }
    assert.equal(path, "/rest/v1/rpc/photograph_catalogue_snapshot_at");
    assert.match(args.expected_revision, /^\d+$/);
    const matching = args.expected_revision === sampledRevision;
    const sampled = matching ? rpcRows(includePalettes, current) : { changed: true };
    calls.push(["at", includePalettes, args.expected_revision, matching]);
    await hooks.afterSnapshot?.({ matching, sampledRevision });
    return Response.json(sampled);
  };
  const publicClient = load("lib/supabase/public.ts", {
    "@supabase/supabase-js": { createClient(url, key, options) {
      return supabase.createClient(url, key, { ...options, global: { fetch: fetchRpc, ...options.global } });
    } },
    "./config": { supabasePublicConfiguration: () => ({ url: "https://catalogue.invalid", publishableKey: "fixture" }) },
  }, { fetch: fetchRpc });
  const queries = load("lib/photographs/queries.ts", {
    "./catalogue-snapshot": snapshot,
    "@/lib/cache-tags": tagModule,
    "@/lib/supabase/public": publicClient,
    react,
    "next/cache": { unstable_cache(fn, key, options) {
      assert.ok(options.tags.includes(tagModule.cacheTags.photographCatalogue));
      if (key[2] === "catalogue-with-palettes") assert.ok(options.tags.includes(tagModule.cacheTags.palettes));
      scopes.push([...key]);
      return unstable_cache(fn, key, options);
    } },
  }, { process: { env: { PHOTOGRAPH_CATALOGUE_CACHE: cacheMode } } });
  return {
    queries, scopes, hooks, calls, start: String(start),
    get: [queries.getPhotographs, queries.getPhotographsWithPalettes],
    commit(photos) {
      current = photos;
      revision += 1n;
      return String(revision);
    },
  };
}

async function checkProjections() {
  const direct = fixture("off");
  const projections = [[], []];
  for (const [k, get] of direct.get.entries()) {
    for (const photos of versions) {
      direct.commit(photos);
      projections[k][photos] = [];
      for (const ranks of versions) {
        direct.hooks.rankBody = ranks;
        direct.calls.length = 0;
        projections[k][photos][ranks] = projectedBody(await get(), rpcRows(k, photos, ranks));
        assert.deepEqual(direct.calls, [["direct", Boolean(k)]], "cache off must use exactly one direct snapshot");
      }
    }
  }
  return projections;
}

function checkModel(projections) {
  for (const mode of ["revision", "direct"]) {
    const result = explore(projections, mode);
    if (result.violation) throw Error(`FAIL ${mode}: ${result.violation.join(" → ")}`);
    const required = mode === "revision"
      ? ["mismatch and retry", "second mismatch and fallback", "mismatch marker hit", "late fill after commit",
        "late fill after newer fill", "post-commit cache hit"]
      : ["storage retry", "storage failure"];
    for (const path of [...required, "direct response", "repeated write", "competing writes"]) {
      assert.ok(result.covered.has(path), `model did not reach ${path}`);
    }
    console.log(`${mode}: ${result.states} states, ${result.edges} transitions, complete and fresh responses.`);
  }
  for (const [mode, failure] of [
    ["split", /inconsistent body/],
    ["stable-key", /stale; lookup began/],
    ["unchecked", /revision and body disagree/],
  ]) {
    const broken = explore(projections, mode);
    assert.match(broken.violation?.at(-1) ?? "", failure, `${mode} control escaped detection`);
    console.log(`Caught ${mode}: ${broken.violation.join(" → ")}`);
  }
}

async function checkQuerySchedules() {
  for (const [k, scope] of keys.entries()) {
    const held = fixture();
    const projections = held.scopes
      .filter(key => key[1] === "photographs" && ["catalogue", "catalogue-with-palettes"].includes(key[2]))
      .map(key => key.slice(1));
    assert.deepEqual(projections.sort(), [["photographs", "catalogue"], ["photographs", "catalogue-with-palettes"]]);
    const sampled = Promise.withResolvers();
    const release = Promise.withResolvers();
    held.hooks.afterSnapshot = ({ matching, sampledRevision }) => {
      if (!matching || sampledRevision !== held.start) return;
      sampled.resolve();
      return release.promise;
    };
    const get = held.get[k];
    const old = get();
    await Promise.race([sampled.promise, old.then(() => {
      assert.deepEqual(held.calls[1], ["at", Boolean(k), held.start, true], "fill must use the sampled revision");
      assert.fail(`${scope}: expected held snapshot`);
    })]);
    const fresh = held.commit(withdraw);
    try {
      assert.equal(body(await get()), expectedBody(k, withdraw));
      assert.equal(body(await held.get[1 - k]()), expectedBody(1 - k, withdraw));
    } finally {
      release.resolve();
    }
    assert.equal(body(await old), expectedBody(k, 0));
    assert.equal(body(await get()), expectedBody(k, withdraw));
    assert.deepEqual(held.calls, [
      ["revision", held.start], ["at", Boolean(k), held.start, true],
      ["revision", fresh], ["at", Boolean(k), fresh, true],
      ["revision", fresh], ["at", !k, fresh, true],
      ["revision", fresh],
    ], `${scope}: late fill must not replace the newer hit`);
    held.calls.length = 0;
    const empty = held.commit(null);
    assert.equal(body(await get()), "[]");
    assert.equal(body(await get()), "[]");
    assert.deepEqual(held.calls, [
      ["revision", empty], ["at", Boolean(k), empty, true], ["revision", empty],
    ], `${scope}: an empty catalogue is a successful cached snapshot`);

    for (const races of [1, 2]) {
      const racing = fixture();
      let afterFirst, afterSecond;
      racing.hooks.afterRevision = () => {
        if (!afterFirst) afterFirst = racing.commit(publish);
        else if (races === 2 && !afterSecond) afterSecond = racing.commit(publish | withdraw);
      };
      assert.equal(body(await racing.get[k]()), expectedBody(k, races === 1 ? publish : publish | withdraw));
      const requests = [
        ["revision", racing.start], ["at", Boolean(k), racing.start, false],
        ["revision", afterFirst], ["at", Boolean(k), afterFirst, races === 1],
      ];
      if (races === 2) requests.push(["direct", Boolean(k)]);
      assert.deepEqual(racing.calls, requests, `${scope}: retry once, then read directly`);
    }

    const replacement = fixture("off");
    replacement.hooks.storageChanged = () => {
      replacement.commit(withdraw);
      return replacement.calls.length === 1;
    };
    assert.equal(body(await replacement.get[k]()), expectedBody(k, withdraw));
    replacement.hooks.storageChanged = () => true;
    await assert.rejects(replacement.get[k](), /storage changed/);
    assert.deepEqual(replacement.calls, Array(4).fill(["direct", Boolean(k)]));
  }
  console.log("Query schedules: delayed old fills, post-commit hits without expiry, revision mismatch, retry and fallback.");
}

async function checkLegacyExpiry() {
  const tag = "catalogue-fixed-key-control";
  const options = { tags: [tag], revalidate: 86400 };
  let value = 0;
  const get = unstable_cache(async () => value, ["catalogue-fixed-key-control"], options);
  const realNow = Date.now;
  let time = Math.floor(performance.timeOrigin + performance.now()) - 1000;
  try {
    Date.now = () => time;
    assert.equal(await get(), 0);
    value = withdraw;
    await incrementalCache.revalidateTag([tag], { expire: 0 });
    assert.equal(await get(), 0, "legacy expiry tie no longer reproduces; review the Next handler");
    time++;
    await incrementalCache.revalidateTag([tag], { expire: 0 });
    assert.equal(await get(), withdraw);

    value = 0;
    const sampled = Promise.withResolvers();
    const release = Promise.withResolvers();
    const getLate = unstable_cache(async () => {
      const snapshot = value;
      if (snapshot === 0) {
        sampled.resolve();
        await release.promise;
      }
      return snapshot;
    }, ["catalogue-fixed-key-late-control"], options);
    const old = getLate();
    await Promise.race([sampled.promise, old.then(() => assert.fail("expected held legacy snapshot"))]);
    value = withdraw;
    time++;
    try {
      await incrementalCache.revalidateTag([tag], { expire: 0 });
      time++;
      assert.equal(await getLate(), withdraw);
    } finally {
      time++;
      release.resolve();
    }
    assert.equal(await old, 0);
    assert.equal(await getLate(), 0, "legacy delayed fill must demonstrate reappearance after a fresh hit");
  } finally {
    Date.now = realNow;
  }
  console.log("Caught legacy expiry tie and delayed overwrite using Next's in-memory FETCH handler.");
}

async function checkBrowser() {
  const server = fixture();
  const route = load("app/api/gallery/palettes/route.ts", {
    "@/lib/photographs/queries": server.queries,
    "@/lib/photographs/storage": { photographUrl: path => `/${path}` },
    "@/lib/seo": { photographImageAlt: () => "" },
    "node:crypto": { createHash },
  }, { Request, Response, Headers });
  assert.notEqual(route.dynamic, "force-static");
  const url = "https://catalogue.invalid/api/gallery/palettes";
  const first = await route.GET(new Request(url));
  const tag = first.headers.get("etag");
  assert.ok(tag);
  assert.match(first.headers.get("cache-control") ?? "", /\bno-store\b/);
  assert.deepEqual((await first.json()).map(photo => photo.filename), ["A.jpg", "B.jpg"]);
  const conditional = () => route.GET(new Request(url, { headers: { "If-None-Match": tag } }));
  const unchanged = await conditional();
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, null);
  server.commit(withdraw);
  const changed = await conditional();
  assert.equal(changed.status, 200);
  assert.deepEqual((await changed.json()).map(photo => photo.filename), ["B.jpg"]);
  console.log("Palette route: the old validator gets 304 before withdrawal and a fresh 200 after it.");

  server.commit(0);
  const requests = [];
  const { loadColourPalettes } = load("lib/photographs/colour-palettes.ts", { "./colour.ts": colours }, {
    Headers, Response,
    async fetch(path, options) {
      assert.equal(path, "/api/gallery/palettes");
      const request = new Request(url, options);
      assert.equal(request.cache, "no-store");
      const response = await route.GET(request);
      const etag = response.headers.get("etag");
      assert.ok(etag);
      assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
      if (response.status === 304) assert.equal(response.body, null);
      requests.push({ match: request.headers.get("if-none-match"), status: response.status, etag });
      return response;
    },
  });
  const filenames = async () => Array.from(await loadColourPalettes(), photo => photo.filename);
  assert.deepEqual(await filenames(), ["A.jpg", "B.jpg"]);
  assert.deepEqual(await filenames(), ["A.jpg", "B.jpg"]);
  server.commit(withdraw);
  assert.deepEqual(await filenames(), ["B.jpg"]);
  assert.deepEqual(await filenames(), ["B.jpg"]);
  assert.deepEqual(requests.map(request => request.status), [200, 304, 200, 304]);
  assert.deepEqual(requests.map(request => request.match),
    [null, requests[0].etag, requests[0].etag, requests[2].etag]);
  assert.notEqual(requests[0].etag, requests[2].etag);
  const retried = await loadColourPalettes({ forceBody: true });
  assert.deepEqual(Array.from(retried, photo => photo.filename), ["B.jpg"]);
  assert.deepEqual(requests.at(-1), { match: null, status: 200, etag: requests[2].etag });
  console.log("Browser loader and route: no-store, 304 reuse, fresh withdrawal, unconditional retry.");
}

globalThis.__incrementalCache = incrementalCache;
try {
  checkModel(await checkProjections());
  await checkQuerySchedules();
  await checkLegacyExpiry();
  await checkBrowser();
} finally {
  delete globalThis.__incrementalCache;
}
if (drift.length) process.exitCode = 2;
else console.log("PASS: catalogue snapshot checks completed.");
