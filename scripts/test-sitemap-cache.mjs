// Exercise the real Next production routes with a loopback PostgREST fixture.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";

const imageOrigin = "https://images.example.test/archive";
const stamp = day => `2026-10-0${day}T12:00:00.123456+00:00`;
const photo = (name, day = 1) => ({
  id: name, filename: `${name}.jpg`, storage_path: `uploads/${name}.jpg`,
  updated_at: stamp(day), captured_at: "2025-01-01", image_width: 900, image_height: 600,
  title: null, alt_text: `Photo ${name}`,
});
const defaultRanks = ["#112233", "#223344", "#334455", "#445566", "#556677"];
const ranks = row => row.colours ?? defaultRanks;
const paletteRows = row => ranks(row).map((hex, index) => ({
  photograph_id: row.id, rank: index + 1, hex, oklab_l: 0.3, oklab_a: 0, oklab_b: 0, weight: 0.2,
}));
const site = { updated_at: stamp(1), footer_text: "Old biography", seo_title: "Old title" };
let photos = [photo("fixed"), photo("edited", 2)];
let revision = 9007199254740992n;
let missingRpc;
let invalidPalette = false;
let hold;
let fixtureError;
const reads = [];

function commitCatalogue(rows) {
  photos = rows;
  revision++;
}

async function postgrest(req, res) {
  const { pathname, searchParams } = new URL(req.url, "http://127.0.0.1");
  const send = (body, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && pathname === "/rest/v1/site_content") {
    assert.equal(searchParams.get("singleton"), "eq.true");
    res.setHeader("content-range", "0-0/1");
    const snapshot = { ...site };
    await pauseRead({ rpc: "site" });
    return send([snapshot]);
  }

  assert.equal(req.method, "POST", pathname);
  const args = await new Response(req).json();
  if (pathname === "/rest/v1/rpc/photograph_palette_snapshot") {
    if (missingRpc === "palette") return send({ code: "PGRST202" }, 404);
    const photo = photos.find(row => row.id === args.p_photograph_id);
    return send(photo ? paletteRows(photo) : []);
  }
  const rpc = pathname.slice("/rest/v1/rpc/photograph_catalogue_".length);
  assert.equal(pathname, `/rest/v1/rpc/photograph_catalogue_${rpc}`);
  const sampledRevision = String(revision);
  const read = { rpc, includePalettes: args.include_palettes, expectedRevision: args.expected_revision };
  reads.push(read);
  if (rpc === missingRpc) {
    return send({ code: "PGRST202", message: "Fixture function unavailable" }, 404);
  }
  let result;
  if (rpc === "revision") {
    assert.deepEqual(args, {});
    result = sampledRevision;
  } else {
    assert.ok(rpc === "snapshot" || rpc === "snapshot_at", pathname);
    assert.equal(typeof args.include_palettes, "boolean");
    if (rpc === "snapshot_at") assert.match(args.expected_revision, /^\d+$/);
    else assert.deepEqual(args, { include_palettes: args.include_palettes });
    result = rpc === "snapshot_at" && args.expected_revision !== sampledRevision ? { changed: true } :
      photos.map((row, sort_order) => ({
        ...row, sort_order,
        palette: args.include_palettes ? paletteRows(row) : [],
      }));
    if (invalidPalette && args.include_palettes && Array.isArray(result)) result[0].palette = [null];
  }

  await pauseRead(read);
  send(result);
}

async function pauseRead(read) {
  if (hold?.match(read)) {
    const { sampled, release } = hold;
    hold = undefined;
    sampled.resolve();
    await release.promise;
  }
}

const db = createServer((req, res) => {
  postgrest(req, res).catch(error => {
    fixtureError ??= error;
    res.writeHead(500).end();
  });
});

await mkdir("build", { recursive: true });
const cwd = await mkdtemp(resolve("build/sitemap-test-"));
const next = resolve("node_modules/next/dist/bin/next");
let server;
let origin;

async function start(env) {
  server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", "0"],
    { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    if (output.includes("Ready")) break;
  }
  origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin, output);
}

async function stop() {
  if (server?.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}

function request(path, init) {
  return fetch(`${origin}${path}`, { ...init, signal: AbortSignal.timeout(20_000) });
}

async function invalidate(scope) {
  assert.equal((await request("/invalidate", { method: "POST", body: scope })).status, 204);
}

async function sitemap() {
  const response = await request("/sitemap.xml");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /xml/);
  assert.match(response.headers.get("cache-control"), /(?:^|,\s*)(?:max-age=0|no-store)(?:,|$)/);
  assert.doesNotMatch(response.headers.get("cache-control"), /s-maxage=[1-9]/);
  return response.text();
}

async function archive() {
  const response = await request("/archive");
  assert.equal(response.status, 200);
  return response.json();
}

async function archiveWithRanks() {
  const response = await request("/archive?include_palettes");
  assert.equal(response.status, 200);
  return response.json();
}

async function palettes({ validator, expectedTag = validator, status = 200, fallback = false } = {}) {
  const headers = validator ? { "If-None-Match": validator } : undefined;
  const response = await request("/api/gallery/palettes", { headers });
  assert.equal(response.status, status);
  assert.match(response.headers.get("cache-control") ?? "", /(?:^|,\s*)no-store(?:,|$)/);
  const etag = response.headers.get("etag");
  if (fallback) assert.equal(etag, null);
  else assert.match(etag ?? "", /^"[\x21\x23-\x7e]+"$/, "expected a strong ETag");
  if (status === 304) {
    assert.equal(etag, expectedTag);
    assert.equal(await response.text(), "");
    return;
  }
  return { etag, body: await response.json() };
}

const archiveIds = rows => rows.map(row => row.id);
const paletteBody = rows => rows.map(row => ({
  filename: row.filename, alt: row.alt_text, year: "2025",
  width: row.image_width, height: row.image_height, imageUrl: `${imageOrigin}/${row.storage_path}`,
  palette: ranks(row).map(hex => ({ hex, lightness: 0.3, axisA: 0, axisB: 0, featureSpace: "oklab" })),
}));
const readPalettes = async () => (await palettes()).body;
const xmlValues = (xml, tag) => Array.from(xml.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, "g")), match => match[1]);

function assertXml(xml, days, label) {
  assert.deepEqual(xmlValues(xml, "lastmod"), days.map(stamp), label);
  assert.deepEqual(xmlValues(xml, "image:loc"), photos.map(row => `${imageOrigin}/${row.storage_path}`), label);
  assert.deepEqual(xmlValues(xml, "loc"), [
    "https://elliotmairet.com/",
    ...photos.map(row => `https://elliotmairet.com/gallery/${encodeURIComponent(row.filename)}`),
  ], label);
}

async function checkMetadata(label, days, { scope, fills = 1 } = {}) {
  if (scope) await invalidate(scope);
  const before = reads.length;
  const xml = await sitemap();
  assertXml(xml, days, label);
  const { body, etag } = await palettes();
  assert.deepEqual(body, paletteBody(photos), label);
  assert.equal(await sitemap(), xml, label);
  assert.deepEqual(await palettes(), { body, etag }, label);
  await palettes({ validator: etag, status: 304 });
  const recent = reads.slice(before);
  assert.equal(recent.filter(read => read.rpc === "revision").length, 5, `${label}: each request checks the revision`);
  for (const includePalettes of [false, true]) {
    const snapshots = recent.filter(read => read.includePalettes === includePalettes);
    assert.equal(snapshots.length, fills, `${label}: repeated requests reuse a heavy catalogue read (include_palettes=${includePalettes})`);
    for (const snapshot of snapshots) {
      assert.equal(snapshot.rpc, "snapshot_at", label);
      assert.equal(snapshot.expectedRevision, String(revision), label);
    }
  }
  console.log(`${label}: passed`);
  return etag;
}

async function withHeldRead(match, request, whileHeld) {
  const sampled = Promise.withResolvers();
  const release = Promise.withResolvers();
  hold = { match, sampled, release };
  const pending = request();
  try {
    await Promise.race([
      sampled.promise,
      pending.then(() => assert.fail("Request completed without reaching the expected fixture RPC")),
    ]);
    await whileHeld();
    release.resolve();
    return await pending;
  } finally {
    hold = undefined;
    release.resolve();
    await pending.catch(() => {});
  }
}

async function raceSnapshots({ label, initial, updated, includePalettes, whileHeld }) {
  commitCatalogue(initial);
  const read = includePalettes ? readPalettes : archive;
  const project = includePalettes ? paletteBody : archiveIds;
  const first = await withHeldRead(
    read => read.rpc === "snapshot_at" && read.includePalettes === includePalettes,
    read,
    async () => {
      commitCatalogue(updated);
      await invalidate("catalogue");
      await whileHeld?.();
    },
  );
  const orderedInitial = project(initial);
  const orderedUpdated = project(updated);
  if (!isDeepStrictEqual(first, orderedInitial)) {
    assert.deepEqual(first, orderedUpdated, `${label}: in-flight request returns one complete ordered snapshot`);
  }
  assert.deepEqual(await read(), orderedUpdated, `${label}: first later request is fresh`);
  assert.deepEqual(await read(), orderedUpdated, `${label}: second later request stays fresh`);
  console.log(`${label}: passed`);
}

async function checkFailedRevision(validator) {
  const before = reads.length;
  const archiveResponse = await request("/archive");
  const paletteResponse = await request("/api/gallery/palettes", { headers: { "If-None-Match": validator } });
  assert.equal(archiveResponse.status, 500, "failed revision must not serve the warm archive");
  assert.equal(paletteResponse.status, 500, "failed revision must not serve the warm palette or its validator");
  assert.equal(paletteResponse.headers.get("etag"), null);
  await Promise.all([archiveResponse.text(), paletteResponse.text()]);
  assert.deepEqual(reads.slice(before).map(read => read.rpc), ["revision", "revision"]);
  console.log("Failed revision: passed");
}

async function checkCacheDisabled(validator) {
  const before = reads.length;
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await archive(), archiveIds(photos));
    assert.deepEqual((await palettes({ validator, fallback: true })).body, paletteBody(photos));
  }
  assert.deepEqual(reads.slice(before).map(({ rpc, includePalettes }) => [rpc, includePalettes]), [
    ["snapshot", false], ["snapshot", true], ["snapshot", false], ["snapshot", true],
  ], "cache disabled bypasses the warm caches and validator");
  console.log("Cache disabled: passed");
}

try {
  db.listen(0, "127.0.0.1");
  await once(db, "listening");
  const env = {
    PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${db.address().port}`,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture",
    NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL: imageOrigin,
  };
  const preflight = () => promisify(execFile)(process.execPath, ["--experimental-strip-types", "scripts/check-catalogue.mjs"], {
    env: { ...env, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture" },
  });
  await preflight();
  for (const rpc of ["snapshot", "revision", "snapshot_at"]) {
    missingRpc = rpc;
    await assert.rejects(preflight(), error =>
      error.code === 1 && error.stderr.includes(`photograph_catalogue_${missingRpc} unavailable`));
  }
  missingRpc = undefined;
  photos.push(photos[0]);
  await assert.rejects(preflight(), /duplicate row/);
  photos.pop();
  invalidPalette = true;
  await assert.rejects(preflight(), /Invalid catalogue snapshot/);
  invalidPalette = false;
  photos[1].colours = [...defaultRanks, "#667788"];
  await assert.rejects(preflight(), /Invalid catalogue snapshot/);
  delete photos[1].colours;
  missingRpc = "palette";
  await assert.rejects(preflight(), /photograph_palette_snapshot unavailable/);
  missingRpc = undefined;
  console.log("Catalogue preflight: detected missing RPCs, duplicate photos and malformed palettes");
  await mkdir(`${cwd}/app/invalidate`, { recursive: true });
  await mkdir(`${cwd}/app/content`, { recursive: true });
  await mkdir(`${cwd}/app/archive`, { recursive: true });
  await mkdir(`${cwd}/app/api/gallery/palettes`, { recursive: true });
  await writeFile(`${cwd}/next.config.mjs`, "export default {};\n");
  await copyFile("app/sitemap.ts", `${cwd}/app/sitemap.ts`);
  await copyFile("app/api/gallery/palettes/route.ts", `${cwd}/app/api/gallery/palettes/route.ts`);
  await writeFile(`${cwd}/tsconfig.json`, JSON.stringify({
    extends: "../../tsconfig.json", include: ["app/**/*.ts"], exclude: ["node_modules"],
    compilerOptions: { paths: { "@/*": ["../../*"] } },
  }));
  await writeFile(`${cwd}/app/archive/route.ts`, `
    import { connection } from "next/server";
    import { getPhotographs, getPhotographsWithPalettes } from "@/lib/photographs/queries";
    export async function GET(request: Request) {
      await connection();
      if (new URL(request.url).searchParams.has("include_palettes")) {
        const photos = await getPhotographsWithPalettes();
        return Response.json(photos.map(({ id, palette }) => [
          id, palette.map(({ rank, hex }) => [rank, hex]),
        ]));
      }
      return Response.json((await getPhotographs()).map(({ id }) => id));
    }
  `);
  await writeFile(`${cwd}/app/content/route.ts`, `
    import { connection } from "next/server";
    import { getSiteContent } from "@/lib/site-content/queries";
    export async function GET() {
      await connection();
      return Response.json(await getSiteContent());
    }
  `);
  await writeFile(`${cwd}/app/invalidate/route.ts`, `
    import { invalidatePhotographs, invalidatePhotographsAndPalettes, invalidateSiteContent } from "@/lib/cache-invalidation";
    export async function POST(request: Request) {
      const action = await request.text();
      if (action === "catalogue") invalidatePhotographsAndPalettes();
      else if (action === "photo") invalidatePhotographs();
      else if (action === "site") invalidateSiteContent();
      else return new Response(null, { status: 400 });
      return new Response(null, { status: 204 });
    }
  `);
  const build = spawn(process.execPath, [next, "build", "--webpack"], { cwd, env, stdio: "inherit" });
  assert.equal((await once(build, "exit"))[0], 0, "fixture production build");
  const manifest = JSON.parse(await readFile(`${cwd}/.next/prerender-manifest.json`, "utf8"));
  assert.equal(manifest.routes["/sitemap.xml"], undefined, "XML must render at request time");
  assert.equal(manifest.routes["/api/gallery/palettes"], undefined, "palette JSON must render at request time");
  await start(env);

  const content = async () => (await request("/content")).json();
  const saved = { footerText: "New biography", seoDescription: "New biography", seoTitle: "New title" };
  const old = await withHeldRead(read => read.rpc === "site", content, async () => {
    site.footer_text = saved.footerText;
    site.seo_title = saved.seoTitle;
    await invalidate("site");
    assert.deepEqual(await content(), saved);
  });
  assert.equal(old.footerText, "Old biography");
  assert.deepEqual(await content(), saved, "A delayed footer read cannot overwrite a later save");
  console.log("Footer and metadata after a delayed read: passed");

  const initialTag = await checkMetadata("Initial metadata", [2, 1, 2]);
  for (const validator of ["*", `W/${initialTag}`, `"other", ${initialTag}`]) {
    await palettes({ validator, expectedTag: initialTag, status: 304 });
  }
  commitCatalogue([photos[0], { ...photos[1], updated_at: stamp(3), alt_text: "Edited description" }]);
  await checkMetadata("CMS edit", [3, 1, 3], { scope: "photo" });
  site.updated_at = stamp(4);
  await checkMetadata("Homepage only", [4, 1, 3], { fills: 0 });
  commitCatalogue([photos[0], { ...photos[1], updated_at: stamp(5), alt_text: "Generated description" }]);
  await checkMetadata("Automatic alt applied", [5, 1, 5], { scope: "photo" });
  commitCatalogue([...photos, photo("new", 6)]);
  await checkMetadata("Upload without invalidation", [6, 1, 5, 6]);
  commitCatalogue(photos.slice(0, -1));
  const oldValidator = await checkMetadata("Withdrawal without invalidation", [5, 1, 5]);
  commitCatalogue([{ ...photos[0], colours: ["#112244", "#334455"] }, photos[1]]);
  const changed = await palettes({ validator: oldValidator });
  assert.notEqual(changed.etag, oldValidator);
  assert.deepEqual(changed.body, paletteBody(photos), "palette replacement without invalidation");
  await palettes({ validator: changed.etag, status: 304 });

  const archiveRows = [
    photo("removed"), ...Array.from({ length: 999 }, (_, i) => photo(`unchanged-${i + 1}`)),
    photo("boundary"), photo("tail"),
  ];
  await raceSnapshots({
    label: "Archive withdrawal and upload", initial: archiveRows,
    updated: [...archiveRows.slice(1), photo("published")], includePalettes: false,
  });
  const paletteRows = Array.from({ length: 201 }, (_, i) => photo(`colour-photo-${i + 1}`));
  await raceSnapshots({
    label: "Palette upload", initial: paletteRows,
    updated: [...paletteRows, photo("published-with-colours")], includePalettes: true,
  });
  let freshPalette;
  const beforeLateFill = reads.length;
  await raceSnapshots({
    label: "Withdrawal with late cache fill", initial: archiveRows,
    updated: archiveRows.slice(1), includePalettes: false,
    async whileHeld() {
      assert.deepEqual(await archive(), archiveIds(photos), "fresh plain fill before the old response returns");
      assert.deepEqual(await archive(), archiveIds(photos), "fresh plain hit before the old response returns");
      freshPalette = await palettes();
      assert.deepEqual(freshPalette.body, paletteBody(photos), "fresh combined key before the old response returns");
    },
  });
  assert.deepEqual(await palettes(), freshPalette, "the plain and combined keys agree after the late fill");
  assert.deepEqual(await archiveWithRanks(), photos.map(row => [
    row.id, ranks(row).map((hex, index) => [index + 1, hex]),
  ]), "the combined query preserves the ordered IDs and ranks");
  assert.deepEqual(reads.slice(beforeLateFill).filter(read => read.rpc !== "revision")
    .map(({ rpc, includePalettes }) => [rpc, includePalettes]), [
    ["snapshot_at", false], ["snapshot_at", false], ["snapshot_at", true],
  ], "the old fill does not replace either fresh cache entry");

  await raceSnapshots({
    label: "Withdrawal with a second expiry before the old fill returns", initial: archiveRows,
    updated: archiveRows.slice(1), includePalettes: true,
    async whileHeld() {
      assert.deepEqual(await readPalettes(), paletteBody(photos));
      await invalidate("catalogue");
    },
  });

  commitCatalogue([photo("before-guarded-read")]);
  const sampledRevision = String(revision);
  const guarded = await withHeldRead(read => read.rpc === "revision", archive,
    () => commitCatalogue([photo("after-guarded-read")]));
  assert.deepEqual(guarded, archiveIds(photos), "revision change between the two RPCs");
  assert.ok(reads.some(read => read.rpc === "snapshot_at" && read.expectedRevision === sampledRevision),
    "the guarded snapshot was asked for the obsolete revision");
  assert.deepEqual(await archive(), archiveIds(photos), "the guarded read cannot poison a later hit");
  console.log("Guarded snapshot mismatch: passed");

  const validator = (await palettes()).etag;
  missingRpc = "revision";
  commitCatalogue([photo("during-revision-failure")]);
  await checkFailedRevision(validator);
  missingRpc = undefined;
  assert.deepEqual(await archive(), archiveIds(photos));
  const recovered = await palettes();
  assert.deepEqual(recovered.body, paletteBody(photos));
  await palettes({ validator: recovered.etag, status: 304 });
  const validPhotos = photos;
  commitCatalogue([{ ...photos[0], colours: [...defaultRanks, "#667788"] }]);
  const rejected = await request("/api/gallery/palettes", { headers: { "If-None-Match": recovered.etag } });
  assert.equal(rejected.status, 500, "An invalid palette cannot validate a cached response");
  assert.equal(rejected.headers.get("etag"), null);
  await rejected.text();
  commitCatalogue(validPhotos);
  assert.deepEqual(await palettes(), recovered);
  await stop();

  await start({ ...env, PHOTOGRAPH_CATALOGUE_CACHE: "off" });
  await checkCacheDisabled(recovered.etag);
} finally {
  await stop();
  db.closeAllConnections();
  await new Promise(done => db.close(done));
  await rm(cwd, { recursive: true, force: true });
  if (fixtureError) console.error("Unexpected fixture request:", fixtureError);
}
if (fixtureError) throw fixtureError;
