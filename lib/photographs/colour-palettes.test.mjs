import assert from "node:assert/strict";
import test from "node:test";

import { decodeColourPalettes } from "./colour-palettes.ts";

const photo = {
  filename: "synthetic.jpg", width: 100, height: 100, year: "2026",
  imageUrl: "/synthetic.jpg",
  palette: [{ hex: "#111111", lightness: 0.1, axisA: 0, axisB: 0, featureSpace: "oklab" }],
};
let generation = 0;
const freshLoader = async () => (await import(`./colour-palettes.ts?test=${generation++}`)).loadColourPalettes;

test("catalogue decoder accepts legacy/OKLab coordinates and optional alt", () => {
  assert.deepEqual(decodeColourPalettes([photo]), [photo]);
  const legacy = { ...photo, alt: "Synthetic photograph", palette: [{ ...photo.palette[0], featureSpace: "cielab", lightness: 10 }] };
  assert.deepEqual(decodeColourPalettes([legacy]), [legacy]);
  assert.deepEqual(decodeColourPalettes([]), []);
});

test("malformed catalogue and required palette fields cannot enter the success cache", () => {
  for (const value of [
    null, {}, { photographs: [] }, [null], [{}],
    [{ ...photo, filename: "" }], [{ ...photo, width: 0 }],
    [{ ...photo, height: Infinity }], [{ ...photo, year: 2026 }],
    [{ ...photo, imageUrl: null }], [{ ...photo, alt: 42 }],
    [{ ...photo, palette: null }], [{ ...photo, palette: Array(6).fill(photo.palette[0]) }],
    ...[
      { hex: "#oops" }, { lightness: NaN }, { axisA: undefined },
      { axisB: "0" }, { featureSpace: "rgb" },
    ].map((change) => [{ ...photo, palette: [{ ...photo.palette[0], ...change }] }]),
  ]) {
    assert.throws(() => decodeColourPalettes(value), /invalid catalogue shape/);
  }
});

function captureFetch(t) {
  const requests = [];
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = (url, options) => {
    assert.equal(url, "/api/gallery/palettes");
    assert.equal(options.cache, "no-store");
    return new Promise((resolve, reject) => requests.push({ resolve, reject, options }));
  };
  return requests;
}

const tagged = (photos, etag = '"initial"') => Response.json(photos, { headers: { ETag: etag } });
const unchanged = (etag = '"initial"') => new Response(null, { status: 304, headers: { ETag: etag } });

test("each activation fetches; a matching 304 reuses exactly the validated decoded object", async (t) => {
  const requests = captureFetch(t);
  const load = await freshLoader();
  const first = load();
  assert.equal(requests[0].options.headers, undefined);
  requests[0].resolve(tagged([photo]));
  const firstCatalogue = await first;

  const warm = load();
  assert.deepEqual(requests[1].options.headers, { "If-None-Match": '"initial"' });
  requests[1].resolve(unchanged());
  assert.equal(await warm, firstCatalogue);

  const withdrawn = load();
  requests[2].resolve(tagged([], '"withdrawn"'));
  assert.deepEqual(await withdrawn, []);
  const retry = load({ forceBody: true });
  assert.equal(requests[3].options.headers, undefined);
  requests[3].resolve(tagged([], '"withdrawn"'));
  assert.notEqual(await retry, await withdrawn, "Retry decodes the new body even when its ETag is unchanged");
});

test("a later activation does not share pending work and an old success cannot replace the validator", async (t) => {
  const requests = captureFetch(t);
  const load = await freshLoader();
  const first = load();
  const second = load();
  requests[1].resolve(tagged([], '"withdrawn"'));
  const secondCatalogue = await second;
  requests[0].resolve(tagged([photo]));
  assert.deepEqual(await first, [photo]);

  const third = load();
  assert.deepEqual(requests[2].options.headers, { "If-None-Match": '"withdrawn"' });
  requests[2].resolve(unchanged('"withdrawn"'));
  assert.equal(await third, secondCatalogue);
});

test("late cancellation and rejection do not alter a newer validation", async (t) => {
  const requests = captureFetch(t);
  const load = await freshLoader();
  const controller = new AbortController();
  const aborted = load({ signal: controller.signal });
  const failed = load();
  const fresh = load();
  requests[2].resolve(tagged([], '"withdrawn"'));
  const freshCatalogue = await fresh;

  controller.abort();
  requests[0].resolve(tagged([photo]));
  requests[1].reject(Error("offline"));
  await assert.rejects(aborted, { name: "AbortError" });
  await assert.rejects(failed, /offline/);

  const warm = load();
  assert.deepEqual(requests[3].options.headers, { "If-None-Match": '"withdrawn"' });
  requests[3].resolve(unchanged('"withdrawn"'));
  assert.equal(await warm, freshCatalogue);
});

test("an absent, weak, or mismatched validator cannot authorize 304 reuse", async (t) => {
  const requests = captureFetch(t);
  const load = await freshLoader();
  for (const [index, etag] of [undefined, 'W/"weak"', 'malformed'].entries()) {
    const activation = load();
    assert.equal(requests[index].options.headers, undefined);
    requests[index].resolve(etag ? tagged([photo], etag) : Response.json([photo]));
    assert.deepEqual(await activation, [photo]);
  }
  const unsolicited = load();
  requests[3].resolve(unchanged());
  await assert.rejects(unsolicited, /did not validate/);
  const taggedActivation = load();
  requests[4].resolve(tagged([photo]));
  await taggedActivation;
  const mismatched = load();
  requests[5].resolve(unchanged('"different"'));
  await assert.rejects(mismatched, /did not validate/);
  const missing = load();
  requests[6].resolve(new Response(null, { status: 304 }));
  await assert.rejects(missing, /did not validate/);
  const retry = load({ forceBody: true });
  requests[7].resolve(unchanged());
  await assert.rejects(retry, /did not validate/);
  const untagged = load();
  requests[8].resolve(Response.json([]));
  await untagged;
  const afterUntagged = load();
  assert.equal(requests[9].options.headers, undefined, "An untagged 200 drops the previous validator");
  requests[9].resolve(Response.json([]));
  assert.deepEqual(await afterUntagged, []);
});

test("HTTP errors, invalid JSON and malformed 2xx are not cached as success", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  for (const response of [
    new Response("", { status: 500 }),
    new Response("{", { headers: { "Content-Type": "application/json" } }),
    Response.json([{ ...photo, palette: [{ hex: "#111111" }] }]),
  ]) {
    const load = await freshLoader();
    let count = 0;
    globalThis.fetch = async () => ++count === 1 ? response : Response.json([photo]);
    const failed = load();
    await assert.rejects(failed);
    assert.deepEqual(await load({ forceBody: true }), [photo]);
    assert.equal(count, 2);
  }
});
