import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { cacheTags } from "../cache-tags.ts";
import * as snapshot from "./catalogue-snapshot.ts";

const live = {
  id: "live-photo", filename: "live.jpg", storage_path: "uploads/live.jpg",
  image_width: 1200, image_height: 800, captured_at: "2026-11-03", updated_at: "2026-11-03T00:00:00Z",
  title: null, alt_text: null, description: null, caption_mode: "description",
  custom_caption: null, text_revision: 0, sort_order: null,
};

function queries({ rowsByTable, cap = 1000, legacy = false, snapshotError = null, direct = false } = {}) {
  const scopes = [], reads = [], revisions = [];
  const state = { revision: "1", beforeSample: undefined, revisionError: null };
  const sampled = Promise.withResolvers();
  const tables = {
    photographs: [live],
    photo_palette_colours: ["live-photo", "deleted-photo"].map(photograph_id => ({
      photograph_id, rank: 1, hex: "#000000", lab_l: 0, lab_a: 0, lab_b: 0, weight: 0.65,
    })),
    photo_oklab_features: [],
    ...rowsByTable,
  };
  function paletteFor(id) {
    const byId = row => row.photograph_id === id;
    const features = tables.photo_oklab_features.filter(byId);
    return features.length ? features : tables.photo_palette_colours.filter(byId);
  }
  const supabase = {
    rpc(name, args) {
      if (name === "photograph_catalogue_revision") {
        revisions.push(state.revision);
        return Promise.resolve({ data: state.revision, error: state.revisionError });
      }
      if (name === "photograph_palette_snapshot") {
        const data = paletteFor(args.p_photograph_id.toLowerCase());
        state.afterPaletteRead?.();
        return Promise.resolve({ data: state.changed?.() ? { changed: true } : data, error: snapshotError });
      }
      const { include_palettes, expected_revision } = args;
      if (name === "photograph_catalogue_snapshot_at") {
        state.beforeSample?.();
        if (expected_revision !== state.revision) {
          return Promise.resolve({ data: { changed: true }, error: null });
        }
      } else {
        assert.equal(name, "photograph_catalogue_snapshot");
        assert.equal(expected_revision, undefined);
      }
      reads.push(include_palettes ? "with palettes" : "photos");
      const data = state.changed?.() ? { changed: true } : tables.photographs.map(photo => ({
        ...photo, palette: include_palettes ? paletteFor(photo.id) : [],
      }));
      sampled.resolve();
      return Promise.resolve({ data, error: snapshotError });
    },
    from: readTable,
  };
  function readTable(table) {
    reads.push(table);
    let rows = tables[table];
    assert.ok(rows, `Unexpected table: ${table}`);
    let offset = 0, limit = cap, error = null;
    return {
      select(columns) {
        if (legacy && columns.includes("text_revision")) error = { code: "42703" };
        return this;
      },
      order() { return this; },
      range(from, to) {
        offset = from;
        limit = Math.min(cap, to - from + 1);
        return this;
      },
      eq(field, value) { rows = rows.filter(row => row[field] === value); return this; },
      maybeSingle() { return Promise.resolve({ data: error ? null : rows[0] ?? null, error }); },
      then(resolve, reject) {
        const data = error ? null : rows.slice(offset, offset + limit);
        state.afterPaletteRead?.();
        return Promise.resolve({ data, error, count: rows.length }).then(resolve, reject);
      },
    };
  }
  const source = ts.transpileModule(readFileSync(new URL("./queries.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  runInNewContext(source, { exports, process: { env: direct ? { PHOTOGRAPH_CATALOGUE_CACHE: "off" } : {} }, require(name) {
    if (name === "react") return { cache: fn => fn };
    if (name === "next/cache") return { unstable_cache(fetcher, keys, options) {
      scopes.push({ keys: [...keys], options });
      const entries = new Map();
      return async revision => {
        assert.equal(typeof revision, "string");
        if (!entries.has(revision)) entries.set(revision, await fetcher(revision));
        return entries.get(revision);
      };
    } };
    if (name === "@/lib/cache-tags") return { cacheTags };
    if (name === "./catalogue-snapshot") return snapshot;
    if (name === "@/lib/supabase/public") return { createPublicClient: () => supabase };
    throw new Error(`Unexpected import: ${name}`);
  } });
  return { ...exports, scopes, reads, state, revisions, sampled: sampled.promise };
}

test("only the two revision-keyed projections persist across requests", () => {
  const { scopes, reads } = queries();
  assert.equal(scopes.length, 2);
  assert.equal(new Set(scopes.map(scope => scope.keys.join(":"))).size, 2);
  for (const { keys, options } of scopes) {
    assert.equal(keys[0], "2026-12-27-revision-v5");
    assert.equal(keys[1], "photographs");
    assert.equal(options.revalidate, 86400);
    if (keys[2] === "catalogue-with-palettes") {
      assert.deepEqual([...options.tags], [cacheTags.photographCatalogue, cacheTags.palettes]);
    } else {
      assert.deepEqual([...options.tags], [cacheTags.photographCatalogue]);
    }
  }
  assert.equal(reads.length, 0);
});

test("two reads of one revision reuse data, while a failed revision check never serves a warm entry", async () => {
  const q = queries();
  await q.getPhotographs();
  await q.getPhotographs();
  assert.deepEqual(q.revisions, ["1", "1"]);
  assert.deepEqual(q.reads, ["photos"]);
  q.state.revisionError = Error("primary unavailable");
  await assert.rejects(q.getPhotographs(), /primary unavailable/);
  q.state.revisionError = null;
  q.state.revision = 12;
  await assert.rejects(q.getPhotographs(), /Invalid catalogue revision/);
});

test("a write between revision and sample retries once, then bypasses the cache during churn", async () => {
  const q = queries();
  q.state.beforeSample = () => { q.state.revision = String(Number(q.state.revision) + 1); };
  const snapshot = await q.getGallerySnapshot();
  assert.equal(snapshot.revision, null);
  assert.equal(snapshot.photographs[0].id, live.id);
  assert.deepEqual(q.revisions, ["1", "2"]);
  q.state.beforeSample = undefined;
  assert.equal((await q.getGallerySnapshot()).revision, "3");
  assert.deepEqual(q.reads, ["with palettes", "with palettes"]);
});

test("the rollback uses a direct snapshot without a revision lookup or persistent cache", async () => {
  const photographs = [live];
  const q = queries({ direct: true, rowsByTable: { photographs } });
  assert.equal((await q.getGallerySnapshot()).photographs.length, 1);
  photographs.pop();
  assert.equal((await q.getGallerySnapshot()).photographs.length, 0);
  assert.deepEqual(q.revisions, []);
  assert.deepEqual(q.reads, ["with palettes", "with palettes"]);
});

test("deleted photographs stay absent from catalogue and direct lookups", async () => {
  const q = queries();
  assert.equal((await q.getPhotographs()).map(photo => photo.filename).join(","), "live.jpg");
  assert.equal(await q.getPhotographByFilename("deleted.jpg"), null);
  assert.equal(await q.getPhotographById("deleted-photo"), null);
  assert.equal((await q.getPhotographByFilename("live.jpg")).id, live.id);
});

test("direct lookups still support the legacy text columns", async () => {
  const q = queries({ legacy: true });
  assert.equal((await q.getPhotographByFilename(live.filename)).id, live.id);
  assert.equal((await q.getPhotographById(live.id)).filename, live.filename);
});

test("cached palette rows cannot resurrect a deleted photograph", async () => {
  const q = queries();
  const photographs = await q.getPhotographsWithPalettes();
  assert.equal(photographs.length, 1);
  assert.equal(photographs[0].id, live.id);
  assert.equal(photographs[0].palette.length, 1);
  assert.equal(photographs[0].palette[0].photographId, live.id);
  assert.equal(photographs[0].palette[0].weight, 0.65);
});

test("the catalogue and capped individual palette queries agree on all ranks and colour spaces", async () => {
  const photographs = Array.from({ length: 5 }, (_, i) => ({ ...live, id: `id-${i}`, filename: `${i}.jpg` }));
  const colours = photograph_id => [1, 2, 3].map(rank => ({ photograph_id, rank, hex: "#123456" }));
  const rowsByTable = {
    photographs,
    photo_palette_colours: [...colours("id-0"), ...colours("id-3"), ...colours("id-4")]
      .map(row => ({ ...row, lab_l: 30, lab_a: 2, lab_b: 1 })),
    photo_oklab_features: [...colours("id-1"), ...colours("id-4")]
      .map(row => ({ ...row, oklab_l: 0.3, oklab_a: 0.02, oklab_b: 0.01 })),
  };
  for (const cap of [2, 1000]) {
    const q = queries({ rowsByTable, cap });
    const result = await q.getPhotographsWithPalettes();
    assert.deepEqual(Array.from(result, photo => photo.id), photographs.map(photo => photo.id));
    assert.deepEqual(Array.from(result, photo => Array.from(photo.palette, c => c.rank)), [[1, 2, 3], [1, 2, 3], [], [1, 2, 3], [1, 2, 3]]);
    assert.equal(result[3].palette[0].featureSpace, "cielab");
    assert.equal(result[4].palette[0].featureSpace, "oklab");
    for (const photo of result) {
      assert.deepEqual([...await q.getPhotographPalette(photo.id)], [...photo.palette], photo.filename);
    }
  }
});

test("a detail page with OKLab features does not depend on the legacy palette service", async () => {
  const q = queries({ rowsByTable: {
    photo_oklab_features: [{ photograph_id: live.id, rank: 1, hex: "#123456", oklab_l: 0.4, oklab_a: 0, oklab_b: 0 }],
    photo_palette_colours: null,
  } });
  const palette = await q.getPhotographPalette(live.id);
  assert.equal(palette[0].hex, "#123456");
});

test("an equal-size palette replacement cannot mix ranks across a two-row cap", async () => {
  const old = ["#111111", "#111112", "#111113"];
  const next = ["#222221", "#222222", "#222223"];
  const features = hexes => hexes.map((hex, i) => ({
    photograph_id: live.id, rank: i + 1, hex, oklab_l: 0.3, oklab_a: 0, oklab_b: 0,
  }));
  const rows = features(old);
  const q = queries({ rowsByTable: { photo_oklab_features: rows }, cap: 2 });
  q.state.afterPaletteRead = () => rows.splice(0, rows.length, ...features(next));
  const read = async () => Array.from(await q.getPhotographPalette(live.id), row => row.hex);
  assert.deepEqual(await read(), old);
  assert.deepEqual(await read(), next);
});

test("an oversized palette cannot enter the catalogue cache or detail view", async () => {
  const colours = Array.from({ length: 6 }, (_, i) => ({
    photograph_id: live.id, rank: i + 1, hex: "#123456", lab_l: 30, lab_a: 2, lab_b: 1,
  }));
  const q = queries({ rowsByTable: { photo_palette_colours: colours } });
  await assert.rejects(q.getGallerySnapshot(), /Invalid catalogue snapshot/);
  await assert.rejects(q.getPhotographPalette(live.id), /Invalid catalogue snapshot/);
  colours.pop();
  assert.equal((await q.getGallerySnapshot()).photographs[0].palette.length, 5);
});

test("snapshot validation rejects mismatched, unordered or unusable ranks", () => {
  const first = { photograph_id: live.id, rank: 1, hex: "#123456", lab_l: 30, lab_a: 2, lab_b: 1 };
  const second = { ...first, rank: 2 };
  for (const invalid of [
    { ...second, photograph_id: "other" },
    { ...second, rank: 1 },
    { ...second, hex: "#oops" },
    { ...second, lab_l: null },
    { ...second, lab_b: Infinity },
    { ...second, weight: -1 },
    { ...second, oklab_l: 0.2, oklab_a: 0, oklab_b: 0 },
  ]) {
    assert.throws(() => snapshot.decodePalette([first, invalid], live.id), /Invalid catalogue snapshot/);
  }
  assert.throws(() => snapshot.decodePalette([second, first], live.id), /Invalid catalogue snapshot/);
  assert.throws(() => snapshot.decodeCatalogue([{ ...live, palette: [first] }], false), /Invalid catalogue snapshot/);
});

test("the detail palette accepts an uppercase edit URL for the same UUID", async () => {
  const id = "acf5fc64-b3da-498a-961e-6071e360bc06";
  const q = queries({ rowsByTable: {
    photo_oklab_features: [{ photograph_id: id, rank: 1, hex: "#123456", oklab_l: 0.4, oklab_a: 0, oklab_b: 0 }],
  } });
  assert.equal((await q.getPhotographPalette(id.toUpperCase()))[0].photographId, id);
});

test("direct and detail snapshots retry storage replacement once and fail closed on churn", async () => {
  const q = queries({ direct: true });
  for (const read of [q.getPhotographs, q.getPhotographsWithPalettes, () => q.getPhotographPalette(live.id)]) {
    let calls = 0;
    q.state.changed = () => ++calls === 1;
    assert.equal((await read()).length, 1);
    assert.equal(calls, 2);
    calls = 0;
    q.state.changed = () => ++calls <= 2;
    await assert.rejects(read(), /changed/);
    assert.equal(calls, 2);
  }
});

test("an unavailable snapshot fails closed without falling back to independent reads", async () => {
  const q = queries({ snapshotError: new Error("Catalogue unavailable") });
  await assert.rejects(q.getPhotographs(), /Catalogue unavailable/);
  await assert.rejects(q.getPhotographsWithPalettes(), /Catalogue unavailable/);
  assert.deepEqual(q.reads, ["photos", "with palettes"]);
});

test("a malformed snapshot cannot duplicate a photograph in the cached catalogue", async () => {
  const q = queries({ rowsByTable: { photographs: [live, live] }, cap: 1 });
  await assert.rejects(q.getPhotographs(), /duplicate row/);
});

test("a concurrent withdrawal and publication cannot mix the two sides of the row cap", async () => {
  const photographs = Array.from({ length: 1002 }, (_, i) => ({ ...live, id: `id-${i}`, filename: `${i}.jpg` }));
  const before = photographs.map(photo => photo.id);
  const q = queries({ rowsByTable: { photographs } });
  const pending = q.getPhotographs();
  await q.sampled;
  photographs.shift();
  photographs.push({ ...live, id: "published" });
  q.state.revision = "2";
  assert.deepEqual(Array.from(await pending, p => p.id), before);
  assert.deepEqual(Array.from(await q.getPhotographs(), p => p.id), photographs.map(p => p.id));
});

test("uploading during colour matching returns one complete set of photographs and ranks", async () => {
  const photographs = Array.from({ length: 201 }, (_, i) => ({ ...live, id: `id-${i}`, filename: `${i}.jpg` }));
  const features = photo => Array.from({ length: 5 }, (_, i) => ({
    photograph_id: photo.id, rank: i + 1, hex: "#112233", oklab_l: 0.3, oklab_a: 0, oklab_b: 0,
  }));
  const colours = photographs.flatMap(features);
  const q = queries({ rowsByTable: { photographs, photo_oklab_features: colours } });
  const pending = q.getPhotographsWithPalettes();
  await q.sampled;
  photographs.push(live);
  colours.push(...features(live));
  q.state.revision = "2";
  const first = await pending;
  assert.equal(first.length, 201);
  assert.ok(first.every(photo => photo.palette.length === 5));
  const next = await q.getPhotographsWithPalettes();
  assert.equal(next.length, 202);
  assert.equal(next.at(-1).palette.length, 5);
});

test("the public gallery fits the Next data cache with 1,002 captioned photographs", async () => {
  const photographs = Array.from({ length: 1002 }, (_, i) => ({
    ...live, id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    filename: `shore-${i}.jpg`, storage_path: `uploads/shore-${i}.jpg`,
    title: "Clouds over the shore at low tide", description: "d".repeat(500), alt_text: "a".repeat(160),
  }));
  const features = photographs.flatMap(photo => Array.from({ length: 5 }, (_, i) => ({
    photograph_id: photo.id, rank: i + 1, hex: "#112233",
    oklab_l: 0.34761035, oklab_a: 0.10692355, oklab_b: -0.05149832, weight: 0.2,
  })));
  const q = queries({ rowsByTable: { photographs, photo_oklab_features: features } });
  const rows = await q.getPhotographsWithPalettes();
  assert.equal(rows.length, 1002);
  assert.ok(rows.every(row => row.altText.length === 160 && row.palette.length === 5));
  const size = JSON.stringify({ kind: "FETCH", data: { body: JSON.stringify(rows) }, revalidate: 86400 }).length;
  assert.ok(size < 2 * 1024 * 1024, `Combined snapshot needs ${size} bytes`);
});

test("the capture year takes priority and arbitrary filename prefixes never become dates", async () => {
  const photos = ["IMG_1234.jpg", "0000.jpg", "20240816-coast.jpg", "1995-shore.jpg", "2010.jpg"]
    .map((filename, i) => ({ ...live, id: `id-${i}`, filename, captured_at: i === 4 ? "2023-03-18" : null }));
  const q = queries({ rowsByTable: { photographs: photos } });
  assert.deepEqual(Array.from(await q.getPhotographs(), photo => photo.year), ["", "", "2024", "1995", "2023"]);
});

test("filename dates must be calendar dates and years must be separate from other text", async () => {
  const filenames = ["20230229_study.jpg", "20249999.jpg", "2024px.jpg", "20240229_coast.jpg"];
  const photographs = filenames.map((filename, i) => ({ ...live, id: `id-${i}`, filename, captured_at: null }));
  const q = queries({ rowsByTable: { photographs } });
  assert.deepEqual(Array.from(await q.getPhotographs(), photo => photo.year), ["", "", "", "2024"]);
});
