import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const base = "/api/admin/dextery-media/assets";
const partOrigin = "https://storage.fixture.invalid";
const filmId = "a1000000-0000-0000-0000-000000000001";
const photoId = "a1000000-0000-0000-0000-000000000002";
const source = { name: "Transfer fixture.mp4", mimeType: "video/mp4", buffer: Buffer.from("local test bytes") };
const photo = { id: photoId, project: "elliot", filename: "Shared test image.jpg", contentType: "image/jpeg", size: 4, kind: "image", status: "ready" };

export async function testCmsSharedMedia({ page, origin, screenshots }) {
  const film = { id: filmId, project: "elliot", filename: "Ready fixture.mp4", contentType: "video/mp4", size: 4, kind: "video", status: "ready" };
  let pending, puts = 0, previews = 0, manifests = 0;
  const confirmed = [];
  const fullMedia = process.env.CMS_TEST_HLS_FIXTURE;

  await page.route(`${origin}${base}**`, async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === base && request.method() === "GET") {
      const items = [film, photo, ...(pending ? [pending] : [])].filter(asset =>
        (!searchParams.has("kind") || asset.kind === searchParams.get("kind"))
        && asset.filename.toLowerCase().includes((searchParams.get("q") ?? "").toLowerCase()));
      return route.fulfill({ json: { items, total: items.length } });
    }
    if (pathname === base && request.method() === "POST") {
      assert.equal(pending, undefined, "Resuming cannot create a duplicate upload");
      const body = request.postDataJSON();
      assert.equal(body.filename, source.name);
      pending = { ...body, id: "a1000000-0000-0000-0000-000000000003", project: "elliot", kind: "video", partSize: 8, status: "uploading", parts: confirmed };
      return route.fulfill({ json: pending, status: 201 });
    }
    if (pathname.endsWith("/preview")) {
      previews++;
      const id = pathname.split("/").at(-2);
      const url = id === filmId ? "master.m3u8" : "still.jpg";
      return route.fulfill({ json: { id, status: "ready", playbackUrl: `${origin}/fixture-preview/${url}`, expiresAt: new Date(Date.now() + 60_000).toISOString() } });
    }
    if (pathname.endsWith("/parts")) {
      return route.fulfill({ json: { url: `${partOrigin}/part/${request.postDataJSON().partNumber}` } });
    }
    if (pathname.endsWith("/complete")) {
      assert.deepEqual(confirmed.map(part => part.partNumber), [1, 2]);
      pending.status = "ready";
    }
    assert.ok(pathname.startsWith(`${base}/${pending.id}`));
    return route.fulfill({ json: pending });
  });
  await page.route(`${origin}/fixture-preview/**`, async route => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    if (name === "still.jpg") {
      return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="64"><rect width="100" height="64" fill="black"/></svg>' });
    }
    if (name.endsWith(".m3u8")) manifests++;
    if (fullMedia && /^[\w.-]+\.(?:m3u8|ts|mp4|m4s)$/.test(name)) {
      const contentType = name.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : name.endsWith(".ts") ? "video/mp2t" : "video/mp4";
      return route.fulfill({ contentType, body: await readFile(join(fullMedia, name)) });
    }
    return route.fulfill({ contentType: "application/vnd.apple.mpegurl", body: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-ENDLIST\n" });
  });
  const firstPart = Promise.withResolvers();
  await page.route(`${partOrigin}/part/*`, async route => {
    puts++;
    if (puts === 1) await firstPart.promise;
    assert.equal(route.request().method(), "PUT");
    assert.equal(route.request().headers().authorization, undefined);
    const partNumber = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    if (partNumber === 2 && puts <= 4) {
      return route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    confirmed.push({ partNumber });
    return route.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*" } });
  });

  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`${origin}/admin/media?sharedMedia=1`);
    await page.getByRole("heading", { name: "Shared library", exact: true }).waitFor();
    await page.getByText(film.filename, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px shared library overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `shared-media-${width}.png`), fullPage: true });
  }
  assert.equal(previews, 0, "No signed preview fetch before opening a record");
  await page.getByLabel("Find shared media").fill("Shared test");
  await page.getByRole("button", { name: "Search", exact: true }).press("Enter");
  await page.getByRole("button", { name: `Preview ${photo.filename}`, exact: true }).click();
  const image = page.getByRole("img", { name: `Preview ${photo.filename}`, exact: true });
  await image.waitFor();
  await page.waitForFunction(node => node.naturalWidth === 100, await image.elementHandle());
  assert.equal(await page.getByText(film.filename, { exact: true }).count(), 0);
  await page.getByLabel("Find shared media").fill("");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByLabel("File type").selectOption("video");
  const manifestResponse = page.waitForResponse(response => response.url().endsWith("/fixture-preview/master.m3u8"));
  await page.getByRole("button", { name: `Preview ${film.filename}`, exact: true }).click();
  const video = page.locator("video");
  await manifestResponse;
  if (fullMedia) {
    await page.waitForFunction(() => document.querySelector("video")?.videoWidth > 0);
    await video.evaluate(node => { node.muted = true; return node.play(); });
    await page.waitForFunction(() => document.querySelector("video")?.currentTime > .2);
  }
  assert.equal(previews, 2);
  assert.equal(manifests, 1, "Opening a video loads the HLS manifest");
  await page.getByRole("button", { name: `Close preview for ${film.filename}` }).click();
  assert.equal(await video.count(), 0);

  function selectFile() {
    return page.locator("#shared-media-file").evaluate((input, { filename, type, bytes }) => {
      const files = new DataTransfer();
      files.items.add(new File([new Uint8Array(bytes)], filename, { type, lastModified: 123456 }));
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, { filename: source.name, type: source.mimeType, bytes: [...source.buffer] });
  }
  await selectFile();
  await page.getByRole("button", { name: "Upload privately", exact: true }).click();
  try {
    await page.getByRole("button", { name: "Pause transfer", exact: true }).waitFor();
    await page.locator('main a[href="/admin/photos"]').click();
    assert.equal(new URL(page.url()).pathname, "/admin/media", "Inventory links cannot interrupt an active upload");
  } finally {
    firstPart.resolve();
  }
  await page.getByRole("alert").filter({ hasText: "Media part transfer failed" }).waitFor();
  assert.deepEqual(confirmed, [{ partNumber: 1 }]);
  await page.reload();
  await page.getByRole("button", { name: `Resume ${source.name}`, exact: true }).click();
  assert.equal(await page.locator("#shared-media-file").evaluate(node => node === document.activeElement), true);
  await selectFile();
  await page.getByRole("button", { name: "Resume transfer", exact: true }).click();
  await page.getByText("Upload complete.", { exact: true }).waitFor();
  assert.deepEqual(confirmed, [{ partNumber: 1 }, { partNumber: 2 }]);
  assert.equal(puts, 5, "Resume skips the already confirmed first part");
  assert.ok(await page.getByText("Catalogue photograph.jpg", { exact: true }).isVisible());
  console.log(`Shared Media: browse, private preview${fullMedia ? " with HLS playback" : " and HLS manifest"}, interrupted transfer, resume after reload and legacy inventory passed`);
  if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "elliot.shared-media" }));
}
