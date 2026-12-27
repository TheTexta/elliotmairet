import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import { photographUrl } from "./photographs/storage.ts";
import {
  absoluteUrl,
  catalogueLastModified,
  photographDisplayTitle,
  photographImageAlt,
  photographDescription,
  photographJsonLd,
  photographPath,
  photographSocialImage,
  serializeJsonLd,
  siteName,
} from "./seo.ts";

const previousR2Url = process.env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL;
before(() => { process.env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL = "https://images.dextery.dev/elliotmairet"; });
after(() => {
  if (previousR2Url === undefined) delete process.env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL;
  else process.env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL = previousR2Url;
});

const photograph = {
  storagePath: "uploads/photo name.jpg",
  width: 6000,
  height: 4000,
  year: "2026",
  altText: "  A mountain at dusk  ",
  title: "Evening",
};

test("social previews request a bounded transformation and advertise its dimensions", () => {
  const image = photographSocialImage(photograph);
  assert.equal(image.url, "https://images.dextery.dev/elliotmairet/uploads/photo%20name.jpg?width=1200&quality=82&format=auto");
  assert.equal(image.width, 1200);
  assert.equal(image.height, 800);
  assert.equal(image.alt, "A mountain at dusk");
  const portrait = photographSocialImage({ ...photograph, width: 4000, height: 6000 });
  assert.equal(portrait.width, 1200);
  assert.equal(portrait.height, 1800);
  // Cloudflare truncates the scaled height; this matches the catalogue's
  // 6379x4575 original and its live 1200x860 transformation.
  assert.equal(photographSocialImage({ ...photograph, width: 6379, height: 4575 }).height, 860);
});

test("social previews do not advertise enlargement of a small source", () => {
  const image = photographSocialImage({ ...photograph, width: 600, height: 400 });
  assert.equal(image.width, 600);
  assert.equal(image.height, 400);
  assert.equal(new URL(image.url).searchParams.get("width"), "1200");
});

test("image descriptions prefer supplied alt text, then title, then the year", () => {
  assert.equal(photographImageAlt(photograph), "A mountain at dusk");
  assert.equal(photographImageAlt({ ...photograph, altText: " " }), "Evening");
  assert.equal(photographImageAlt({ ...photograph, altText: null, title: null }), "Photograph from 2026");
  assert.equal(photographImageAlt({ ...photograph, altText: null, title: null }, ""), "");
});

test("undated photographs omit the year from alt text, descriptions and structured data", () => {
  const photo = { ...photograph, year: "", altText: null, title: null, filename: "IMG_1234.jpg" };
  assert.equal(photographImageAlt(photo), "Photograph");
  assert.equal(photographDescription(photo), "Photograph by Elliot Mairet.");
  assert.equal(photographDisplayTitle({ ...photo, filename: ".jpg" }), "Photograph");
  assert.equal(photographJsonLd({ ...photo, title: "Shore" }).description, "Shore. Photograph by Elliot Mairet.");
});

function loadRoute(path, mocks) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  runInNewContext(source, { exports, process: { env: {} }, require(name) {
    assert.ok(Object.hasOwn(mocks, name), `Unexpected dependency: ${name}`);
    return mocks[name];
  } });
  return exports;
}

test("page and social titles follow the structured name and keep one encoded canonical", async () => {
  const photo = { ...photograph, filename: "Soirée_d'été-photo 2.JPG", description: "An approved description." };
  const { generateMetadata } = loadRoute("../app/(public)/gallery/[filename]/page.tsx", {
    "react/jsx-runtime": {}, "react": {}, "next/navigation": {},
    "@/lib/photographs/queries": { getPhotographByFilename: async filename => {
      if (filename === "missing.jpg") return null;
      assert.equal(filename, photo.filename);
      return photo;
    } },
    "@/lib/photographs/storage": {},
    "@/lib/seo": { absoluteUrl, photographDescription, photographDisplayTitle, photographPath, photographSocialImage, siteName },
    "../content-frame": {}, "../fading-image": {}, "../image-sizes": {},
    "../scroll-to-top": {}, "./photograph-colour-selection": {},
  });
  const encoded = "Soir%C3%A9e_d'%C3%A9t%C3%A9-photo%202.JPG";
  for (const [title, expected] of [
    ["Evening", "Evening"],
    ['  Montréal & "l’été" </script>  ', 'Montréal & "l’été" </script>'],
    ["  ", "Soirée d'été photo 2"],
    [null, "Soirée d'été photo 2"],
  ]) {
    photo.title = title;
    const metadata = await generateMetadata({ params: Promise.resolve({ filename: photo.filename }) });
    const serialized = serializeJsonLd(photographJsonLd(photo));
    assert.ok(!serialized.includes("<"));
    const structured = JSON.parse(serialized);
    assert.equal(structured.name, expected);
    assert.equal(metadata.title.absolute, `${expected} | Elliot Mairet`);
    assert.equal(metadata.openGraph.title, metadata.title.absolute);
    assert.equal(metadata.twitter.title, metadata.title.absolute);
    for (const value of [metadata, metadata.openGraph, metadata.twitter]) assert.equal(value.description, photo.description);
    for (const social of [metadata.openGraph, metadata.twitter]) {
      assert.equal(social.images.length, 1);
      assert.deepEqual(social.images[0], photographSocialImage(photo));
    }
    assert.equal(metadata.alternates.canonical, `/gallery/${encoded}`);
    assert.equal(metadata.openGraph.url, `https://elliotmairet.com/gallery/${encoded}`);
    assert.equal(structured.url, metadata.openGraph.url);
  }
  const missing = await generateMetadata({ params: Promise.resolve({ filename: "missing.jpg" }) });
  assert.equal(missing.robots.index, false);
  assert.equal(missing.robots.follow, false);
  assert.equal(missing.alternates, undefined);
});

test("Next passes a decoded filename to metadata and an encoded segment to the photograph page", async () => {
  const lookups = [];
  const route = loadRoute("../app/(public)/gallery/[filename]/page.tsx", {
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null }, "react": {}, "next/navigation": {},
    "@/lib/photographs/queries": {
      getPhotographByFilename: async filename => {
        lookups.push(filename);
        return { ...photograph, filename };
      },
      getPhotographPalette: async () => [],
    },
    "@/lib/photographs/storage": { photographUrl },
    "@/lib/seo": { absoluteUrl, photographDescription, photographDisplayTitle, photographPath, photographSocialImage, photographImageAlt, photographJsonLd, serializeJsonLd, siteName },
    "../content-frame": {}, "../fading-image": {}, "../image-sizes": { heroImageProps: () => ({}) },
    "../scroll-to-top": {}, "./photograph-colour-selection": {},
  });
  for (const filename of ["blue sky.jpg", "blue%20sky.jpg", "100%.jpg", "La forêt.jpg"]) {
    const segment = encodeURIComponent(filename);
    const metadata = await route.generateMetadata({ params: Promise.resolve({ filename }) });
    await route.default({ params: Promise.resolve({ filename: segment }) });
    assert.deepEqual(lookups.splice(0), [filename, filename]);
    assert.equal(metadata.alternates.canonical, `/gallery/${segment}`);
  }
});

test("the sitemap keeps one canonical and original per photograph regardless of display title", async () => {
  const photos = ["La forêt.jpg", "The lake.jpg"].map(filename => ({
    ...photograph, filename, storagePath: `uploads/${filename}`, updatedAt: "2026-11-02T00:00:00Z",
  }));
  const { default: sitemap } = loadRoute("../app/sitemap.ts", {
    "@/lib/photographs/queries": { getPhotographs: async () => photos },
    "@/lib/site-content/queries": { readSiteContentUpdatedAt: async () => "2026-11-03T00:00:00Z" },
    "@/lib/photographs/storage": { photographUrl },
    "@/lib/seo": { absoluteUrl, catalogueLastModified, photographPath },
  });
  const entries = await sitemap();
  assert.equal(entries.length, photos.length + 1);
  assert.equal(entries[0].url, "https://elliotmairet.com/");
  assert.equal(entries[0].lastModified, "2026-11-03T00:00:00Z");
  for (const [index, photo] of photos.entries()) {
    const entry = entries[index + 1];
    const structured = photographJsonLd(photo);
    assert.equal(entry.url, structured.url);
    assert.equal(entry.lastModified, photo.updatedAt);
    assert.equal(entry.images.length, 1);
    assert.equal(entry.images[0], structured.contentUrl);
    assert.equal(entry.images[0], `https://images.dextery.dev/elliotmairet/uploads/${encodeURIComponent(photo.filename)}`);
  }
});

test("structured data cannot terminate its script element and still round-trips", () => {
  const value = { description: '</script><script>alert("example")</script> & <landscape>' };
  const serialized = serializeJsonLd(value);
  assert.ok(!serialized.includes("<"));
  assert.deepEqual(JSON.parse(serialized), value);
});

test("homepage modification time uses the newest instant rather than catalogue order", () => {
  assert.equal(catalogueLastModified([
    { updatedAt: "2026-10-14T10:00:00Z" },
    { updatedAt: "2026-10-14T09:00:00-04:00" },
    { updatedAt: "2026-10-13T10:00:00Z" },
  ]), "2026-10-14T09:00:00-04:00");
  assert.equal(catalogueLastModified([]), undefined);
  assert.equal(catalogueLastModified([{ updatedAt: "invalid" }]), undefined);
  assert.equal(catalogueLastModified([], "2026-11-01T00:00:00Z"), "2026-11-01T00:00:00Z");
  assert.equal(catalogueLastModified([], "invalid"), undefined);
  assert.equal(catalogueLastModified([{ updatedAt: "2026-11-01T00:00:00.010002Z" }],
    "2026-11-01T00:00:00.010001Z"), "2026-11-01T00:00:00.010002Z");
});

test("automatic alt completion expires the sitemap only when text is applied", async () => {
  const paths = [];
  const cache = { revalidatePath: path => paths.push(path), revalidateTag() {} };
  const invalidation = loadRoute("./cache-invalidation.ts", {
    "next/cache": cache, "./cache-tags": loadRoute("./cache-tags.ts", {}),
  });
  let applied = false;
  const { processAutomaticPhotographText } = loadRoute("./photographs/automatic-text.ts", {
    "server-only": {}, "next/cache": cache, "@/lib/cache-invalidation": invalidation,
    "@/lib/supabase/public": {}, "./automatic-text-runner": {
      async runAutomaticTextJob({ onApplied }) {
        if (applied) onApplied();
        return { kind: "description_alt", status: applied ? "completed" : "failed" };
      },
    },
  });
  await processAutomaticPhotographText();
  assert.deepEqual(paths, []);
  applied = true;
  assert.equal((await processAutomaticPhotographText()).status, "completed");
  assert.ok(paths.includes("/sitemap.xml"));
});

test("approved descriptions and manual captions stay independent across SEO and JSON-LD", () => {
  const photo = { ...photograph, filename: "photo.jpg", description: "An approved factual description.",
    captionMode: "custom", customCaption: "Owner caption", capturedAt: null };
  assert.equal(photographDescription(photo), photo.description);
  assert.equal(photographImageAlt(photo), "A mountain at dusk");
  assert.equal(photographJsonLd(photo).description, photo.description);
  assert.equal(photographJsonLd(photo).caption, "Owner caption");
  assert.equal(photographJsonLd({ ...photo, captionMode: "hidden" }).caption, undefined);
  assert.match(photographDescription({ ...photo, description: null }), /Evening/);
});
