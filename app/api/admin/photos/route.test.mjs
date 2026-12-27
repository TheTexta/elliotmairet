import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import readExif from "exif-reader";
import sharp from "sharp";
import ts from "typescript";

import * as config from "../../../../lib/photographs/config.ts";
import * as objects from "../../../../lib/r2/objects.ts";
import { reconcilePreview } from "../../../../lib/r2/previews.ts";
import * as access from "../../../../lib/shared-cms/access.ts";

// Same transpile/VM seam as the admin tests, but fail closed on every import.
// No real server clients, environment files, network, or after() work are loaded.
function load(path, mocks, env = {}) {
  const exports = {};
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  runInNewContext(source, {
    exports, Buffer, URL, Error,
    process: { env: { ...env, NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL: "https://images.example.test/elliotmairet" } },
    console: { error() {} },
    require(name) {
      assert.ok(Object.hasOwn(mocks, name), `Unexpected dependency: ${name}`);
      return mocks[name];
    },
  });
  return exports;
}

const { imageMetadata } = load("../../../../lib/photographs/analyse-image.ts", {
  "exif-reader": readExif, sharp,
  "../palette/rgb.js": {},
  "../palette/mmcq-vibrant.js": { MMCQ_SAMPLE_LONGEST_SIDE: 256 },
  "../palette/analyse-buffer.ts": { extractImagePalette() { assert.fail("Metadata-only fixture must not analyse palettes"); } },
  "./config.ts": config,
});
const jpeg = await sharp({ create: { width: 8, height: 6, channels: 3, background: "red" } }).jpeg().toBuffer();
const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: "blue" } }).png().toBuffer();
const deliverySource = { bytes: Buffer.from("derived-webp"), contentType: "image/webp" };
const analysis = {
  algorithm: "fixture-cielab", algorithm_iterations: 3, sample_longest_side: 256,
  palette_size: 1, analyzed_at: "2026-11-01T00:00:00Z",
  colours: [{ hex: "#ff0000", lab_l: 53, lab_a: 80, lab_b: 67 }],
  oklab_features: { algorithm: "fixture-oklab", algorithm_iterations: 2, sample_longest_side: 256,
    feature_count: 1, analyzed_at: "2026-11-01T00:00:00Z", features: [{ hex: "#ff0000", oklab_l: 0.63, oklab_a: 0.22, oklab_b: 0.13 }] },
};

function harness({ user = { id: "synthetic-admin" }, admin = true, previews, previewClient } = {}) {
  const staged = new Map(), published = new Map(), catalogue = new Map(), reservations = new Map();
  const events = [], scheduled = [];
  const failures = { reservation: false, publish: false, signing: false, cleanup: false, scheduling: false };
  const supabase = {
    auth: { getUser: async () => ({ data: { user } }) },
    async rpc(name, args) {
      events.push(name);
      if (name === "is_admin") return { data: admin, error: null };
      if (name === "record_storage_cleanup_job") {
        if (failures.reservation) return { error: { message: "Synthetic reservation failure" } };
        reservations.set(args.job_storage_path, structuredClone(args));
      } else if (name === "cancel_storage_upload_reservation") {
        reservations.delete(args.job_storage_path);
      } else if (name === "publish_photograph_with_oklab") {
        if (failures.publish) return { error: { message: "Synthetic transaction failure" } };
        assert.ok(reservations.has(args.p_storage_path), "Publication must retain a recovery reservation until commit");
        assert.ok(published.has(args.p_storage_path), "Object must exist before catalogue commit");
        assert.equal(catalogue.has(args.p_photograph_id), false, "No duplicate insert");
        catalogue.set(args.p_photograph_id, structuredClone(args));
        // The existing RPC retains the public reservation; cleanup listings
        // exclude paths belonging to catalogue rows. Only staging is cancelled.
      } else assert.fail(`Unexpected RPC: ${name}`);
      return { error: null };
    },
    from(table) {
      assert.equal(table, "photographs");
      events.push("catalogue-read");
      let id;
      const chain = {
        select: () => chain,
        eq(column, value) { assert.equal(column, "id"); id = value; return chain; },
        async maybeSingle() {
          const row = catalogue.get(id);
          return { data: row ? { storage_path: row.p_storage_path, filename: row.p_filename } : null, error: null };
        },
      };
      return chain;
    },
  };
  const auth = load("../../../../lib/supabase/admin.ts", {
    react: { cache },
    "@/lib/shared-cms/access": access,
    "./server": { createClient: async () => supabase },
    "next/navigation": { redirect() { assert.fail("Route must return HTTP denial"); } },
  });
  const mocks = {
    "node:crypto": crypto,
    "next/server": { NextResponse: Response, after: callback => {
      if (failures.scheduling) throw new Error("Synthetic after failure");
      scheduled.push(callback);
    } },
    "@/lib/cache-invalidation": { invalidatePhotographsAndPalettes() {
      events.push("invalidate");
      if (failures.expiry) throw Error("Cache unavailable");
    } },
    "@/lib/photographs/analyse-image": {
      imageMetadata,
      analyseImage: async () => analysis,
    },
    "@/lib/photographs/automatic-text": { processAutomaticPhotographText() { assert.fail("No AI work in offline route tests"); } },
    "@/lib/r2/image-source": { createImageDeliverySource: async () => deliverySource },
    "@/lib/photographs/config": config,
    "@/lib/r2/objects": objects,
    "@/lib/supabase/admin": auth,
    "@/lib/r2/server": {
      async ensurePublishedPreview(path, isPublished, uploaded) {
        if (previewClient) return reconcilePreview(previewClient, "elliotmairet", path, isPublished, uploaded);
        if (await isPublished() && published.has(path)) {
          events.push(uploaded ? `preview:${uploaded.sha256}` : "preview-replay");
        }
        if (failures.preview) throw Error("Synthetic preview failure");
      },
      async createStagedUploadUrl(path) {
        events.push("sign");
        assert.ok(reservations.has(path), "Reserve before issuing any upload capability");
        if (failures.signing) throw new Error("Synthetic signing failure");
        return `https://staging.example.test/${path}`;
      },
      async downloadStagedObject(path) {
        events.push("download");
        assert.ok(staged.has(path));
        return staged.get(path);
      },
      async copyStagedObjectToPublished(source, destination, contentType, etag, length, checksum, derived) {
        events.push("copy");
        assert.ok(reservations.has(destination), "Reserve public object before copying");
        const object = staged.get(source);
        assert.equal(etag, object.etag);
        assert.equal(length, object.bytes.length);
        assert.equal(checksum, createHash("sha256").update(object.bytes).digest("hex"));
        assert.equal(derived, deliverySource, "Derived-source linkage must accompany original checksum and bytes");
        published.set(destination, { bytes: Buffer.from(object.bytes), contentType, checksum });
      },
      async deleteStagedObject(path) {
        events.push("delete-staged");
        if (failures.cleanup) throw new Error("Synthetic cleanup failure");
        staged.delete(path);
      },
    },
  };
  const publication = load("../../../../lib/photographs/publication.ts", mocks, { ELLIOT_PREVIEW_WRITES: previews });
  const { POST } = load("./route.ts", { ...mocks, "@/lib/photographs/publication": publication });
  async function post(body) {
    return POST(new Request("https://site.example.test/api/admin/photos", { method: "POST", body: JSON.stringify(body) }));
  }
  async function prepare() {
    const response = await post({ phase: "prepare", contentType: "image/jpeg", size: jpeg.length, filename: "synthetic.jpg" });
    assert.equal(response.status, 200);
    const paths = await response.json();
    staged.set(paths.stagingPath, { bytes: jpeg, contentType: "image/jpeg", etag: "synthetic-etag", contentLength: jpeg.length });
    return { phase: "publish", contentType: "image/jpeg", filename: "synthetic.jpg", storagePath: paths.storagePath, stagingPath: paths.stagingPath };
  }
  return { post, prepare, staged, published, catalogue, reservations, events, failures, scheduled };
}

test("authenticated publish through Sharp and replay recover a lost preview acknowledgement after staging cleanup", async () => {
  const store = new Map();
  let puts = 0;
  const h = harness({ previews: "true", previewClient: { async send(command) {
    const { Key, Body, Metadata, ContentType, IfNoneMatch, IfMatch, CacheControl } = command.input;
    assert.equal(h.catalogue.size, 1);
    const original = h.published.get(Key);
    if (original) {
      if (command.constructor.name === "GetObjectCommand") assert.equal(IfMatch, '"original"');
      return { ETag: '"original"', ContentType: original.contentType, ContentLength: original.bytes.length,
        Metadata: { sourcesha256: original.checksum }, Body: { transformToByteArray: () => original.bytes } };
    }
    if (command.constructor.name === "PutObjectCommand") {
      puts++;
      assert.equal(IfNoneMatch, "*");
      store.set(Key, { ETag: '"preview"', Metadata, ContentType, CacheControl, ContentLength: Body.length,
        Body: { transformToByteArray: () => Body } });
      throw Error("Lost acknowledgement");
    }
    if (!store.has(Key)) throw Object.assign(Error("Missing"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
    h.events.push("preview-read-back");
    return store.get(Key);
  } } });
  const body = await h.prepare();
  assert.equal((await h.post(body)).status, 200);
  assert.equal(h.staged.size, 0);
  assert.equal((await h.post(body)).status, 200);
  assert.equal(puts, 1);
  assert.equal(store.size, 1);
  assert.equal(h.events.filter(e => e === "preview-read-back").length, 1);
  assert.equal(h.events.filter(e => e === "publish_photograph_with_oklab").length, 1);
  assert.equal(h.events.filter(e => e === "download").length, 1);
});

test("JPEG preview writes require opt-in and a committed row; failure is replayable without a second publish", async () => {
  for (const previews of ["true", "false", undefined]) {
    const h = harness({ previews }), body = await h.prepare();
    h.failures.publish = true;
    assert.equal((await h.post(body)).status, 400);
    assert.ok(!h.events.some(e => e.startsWith("preview")));
    h.failures.publish = false;
    h.failures.preview = true;
    assert.equal((await h.post(body)).status, 200);
    h.failures.preview = false;
    assert.equal((await h.post(body)).status, 200);
    assert.deepEqual(h.events.filter(e => e.startsWith("preview")), previews === "true"
      ? [`preview:${createHash("sha256").update(jpeg).digest("hex")}`, "preview-replay"] : []);
    assert.equal(h.catalogue.size, 1);
  }
});

for (const [name, identity] of [["anonymous", { user: null }], ["signed-in nonadmin", { admin: false }]]) {
  test(`${name} cannot prepare or publish objects`, async () => {
    const h = harness(identity);
    for (const phase of ["prepare", "publish"]) {
      const response = await h.post({ phase });
      assert.equal(response.status, 401);
      assert.match((await response.json()).error, /Administrator access/);
    }
    assert.deepEqual(h.events, identity.user === null ? [] : ["is_admin", "is_admin"]);
    for (const state of [h.staged, h.published, h.catalogue, h.reservations]) assert.equal(state.size, 0);
    assert.equal(h.scheduled.length, 0);
  });
}

for (const [name, object, message] of [
  ["stored MIME mismatch", { bytes: jpeg, contentType: "image/png" }, /does not match the prepared upload/],
  ["JPEG MIME with real PNG bytes", { bytes: png, contentType: "image/jpeg" }, /does not match its contents/],
]) {
  test(`${name} leaves only the staged object and its recovery reservation`, async () => {
    const h = harness(), body = await h.prepare();
    h.staged.set(body.stagingPath, { ...h.staged.get(body.stagingPath), ...object });
    const before = { ...h.staged.get(body.stagingPath), bytes: Buffer.from(object.bytes) };
    const response = await h.post(body);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, message);
    assert.deepEqual(h.staged.get(body.stagingPath), before);
    assert.deepEqual([...h.reservations.keys()], [body.stagingPath]);
    assert.equal(h.published.size, 0);
    assert.equal(h.catalogue.size, 0);
    assert.equal(h.events.includes("copy"), false);
    assert.equal(h.scheduled.length, 0);
  });
}

test("prepare reservation failure issues no signed capability or object", async () => {
  const h = harness();
  h.failures.reservation = true;
  const response = await h.post({ phase: "prepare", contentType: "image/jpeg", size: jpeg.length, filename: "synthetic.jpg" });
  assert.equal(response.status, 500);
  assert.equal(h.events.includes("sign"), false);
  for (const state of [h.staged, h.published, h.catalogue, h.reservations]) assert.equal(state.size, 0);
});

test("failed signing releases the prepare reservation without creating objects", async () => {
  const h = harness();
  h.failures.signing = true;
  const response = await h.post({ phase: "prepare", contentType: "image/jpeg", size: jpeg.length, filename: "synthetic.jpg" });
  assert.equal(response.status, 500);
  for (const state of [h.staged, h.published, h.catalogue, h.reservations]) assert.equal(state.size, 0);
});

test("public cleanup reservation failure prevents copy and catalogue publication", async () => {
  const h = harness(), body = await h.prepare();
  h.failures.reservation = true;
  const response = await h.post(body);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /could not be prepared for publication/);
  assert.deepEqual(h.staged.get(body.stagingPath).bytes, jpeg);
  assert.deepEqual([...h.reservations.keys()], [body.stagingPath]);
  assert.equal(h.published.size, 0);
  assert.equal(h.catalogue.size, 0);
  assert.equal(h.events.includes("copy"), false);
});

test("copy success then DB failure preserves both reserved objects; identical retry commits once", async () => {
  const h = harness(), body = await h.prepare();
  h.failures.publish = true;
  const response = await h.post(body);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /could not be added/);
  assert.equal(h.catalogue.size, 0);
  assert.deepEqual(h.staged.get(body.stagingPath).bytes, jpeg);
  assert.deepEqual(h.published.get(body.storagePath).bytes, jpeg);
  assert.deepEqual([...h.reservations.keys()].sort(), [body.stagingPath, body.storagePath].sort());
  for (const [path, reservation] of h.reservations) {
    assert.equal(reservation.job_storage_path, path);
    assert.equal(reservation.job_storage_provider, "r2");
    assert.equal(reservation.job_operation, "upload");
    assert.ok(Date.parse(reservation.job_not_before) > Date.now());
  }
  assert.equal(h.events.includes("delete-staged"), false);
  assert.equal(h.scheduled.length, 0);
  h.failures.publish = false;
  assert.equal((await h.post(body)).status, 200);
  assert.equal(h.catalogue.size, 1);
  const row = [...h.catalogue.values()][0];
  assert.equal(row.p_storage_path, body.storagePath);
  assert.equal(row.p_filename, body.filename);
  assert.equal(row.p_image_width, 8);
  assert.equal(row.p_image_height, 6);
  assert.equal(h.staged.size, 0);
  assert.deepEqual([...h.reservations.keys()], [body.storagePath]);
  assert.deepEqual(h.published.get(body.storagePath).bytes, jpeg);
});

test("failed cache expiry cannot turn a committed upload into a failure or skip text scheduling", async () => {
  const h = harness(), body = await h.prepare();
  h.failures.expiry = true;
  assert.equal((await h.post(body)).status, 200);
  assert.ok(h.events.includes("invalidate"));
  assert.equal(h.catalogue.size, 1);
  assert.equal(h.scheduled.length, 1);
});

test("accepted replay after lost response does not download, copy, or insert again", async () => {
  const h = harness(), body = await h.prepare();
  assert.equal((await h.post(body)).status, 200);
  const before = structuredClone([...h.catalogue]);
  const object = h.published.get(body.storagePath);
  h.events.length = 0;
  const response = await h.post(body);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).message, "Photograph published.");
  assert.deepEqual([...h.catalogue], before);
  assert.equal(h.published.size, 1);
  assert.equal(h.published.get(body.storagePath), object);
  assert.equal(h.staged.size, 0);
  assert.deepEqual([...h.reservations.keys()], [body.storagePath]);
  assert.deepEqual(h.events, ["is_admin", "catalogue-read", "delete-staged", "cancel_storage_upload_reservation", "invalidate"]);
});

test("publication carries distinct CIELAB and OKLab payloads plus normalized metadata", async () => {
  const h = harness(), body = await h.prepare();
  assert.equal((await h.post({ ...body, capturedAt: "2026-11-03", title: " Title ", altText: " Alt ", sortOrder: "42" })).status, 200);
  const row = [...h.catalogue.values()][0];
  assert.equal(row.p_algorithm, analysis.algorithm);
  assert.deepEqual(row.p_colours, analysis.colours);
  assert.equal(row.p_oklab_algorithm, analysis.oklab_features.algorithm);
  assert.deepEqual(row.p_oklab_features, analysis.oklab_features.features);
  assert.equal(row.p_captured_at, "2026-11-03");
  assert.equal(row.p_title, "Title");
  assert.equal(row.p_alt_text, "Alt");
  assert.equal(row.p_sort_order, 42);
});

test("cleanup and background scheduling failures cannot undo publication or replay success", async () => {
  const h = harness(), body = await h.prepare();
  h.failures.cleanup = true;
  h.failures.scheduling = true;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await h.post(body);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).automaticText, "queued");
    assert.equal(h.catalogue.size, 1);
    assert.equal(h.staged.size, 1);
    assert.equal(h.published.size, 1);
    assert.deepEqual([...h.reservations.keys()].sort(), [body.stagingPath, body.storagePath].sort());
  }
});

test("publish validates metadata only for a new publication, preserving replay identity semantics", async () => {
  const h = harness(), body = await h.prepare();
  const response = await h.post({ ...body, capturedAt: "2026-02-30" });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Captured date must be a valid date using YYYY-MM-DD.");
  assert.equal(h.events.includes("copy"), false);
  assert.equal((await h.post(body)).status, 200);
  assert.equal((await h.post({ ...body, capturedAt: "2026-02-30", title: {} })).status, 200);
});

for (const [body, error] of [
  [{ phase: "wrong" }, "Invalid upload phase."],
  [{ phase: "prepare", size: jpeg.length, contentType: "image/gif", filename: "photo.gif" }, "Use a JPG, PNG, or WEBP image."],
  [{ phase: "prepare", size: jpeg.length, contentType: "image/jpeg", filename: "../photo.jpg" }, "Invalid image filename."],
  [{ phase: "prepare", size: jpeg.length, contentType: "image/jpeg", filename: "photo.jpg", sortOrder: "1.5" }, "Sort order must be a whole number."],
]) {
  test(`invalid command preserves exact HTTP error: ${error}`, async () => {
    const h = harness();
    const response = await h.post(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, error);
    assert.deepEqual(h.events, ["is_admin"]);
  });
}

for (const mismatch of ["filename", "stored path", "staging identity"]) {
  test(`replay denies ${mismatch} mismatch without altering existing publication`, async () => {
    const h = harness(), body = await h.prepare();
    assert.equal((await h.post(body)).status, 200);
    const attempt = { ...body };
    if (mismatch === "filename") attempt.filename = "different.jpg";
    if (mismatch === "stored path") [...h.catalogue.values()][0].p_storage_path = body.storagePath.replace(".jpg", ".png");
    if (mismatch === "staging identity") attempt.stagingPath = `staging/00000000-0000-4000-8000-000000000001.jpg`;
    const before = structuredClone([...h.catalogue]);
    const object = h.published.get(body.storagePath);
    h.events.length = 0;
    assert.equal((await h.post(attempt)).status, mismatch === "staging identity" ? 400 : 409);
    assert.deepEqual([...h.catalogue], before);
    assert.equal(h.published.get(body.storagePath), object);
    assert.equal(h.published.size, 1);
    assert.equal(h.staged.size, 0);
    assert.deepEqual([...h.reservations.keys()], [body.storagePath]);
    assert.deepEqual(h.events, mismatch === "staging identity" ? ["is_admin"] : ["is_admin", "catalogue-read"]);
  });
}
import { cache } from "react";
