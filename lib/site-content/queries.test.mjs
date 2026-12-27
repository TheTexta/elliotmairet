import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import { masonryGap } from "../photographs/masonry-geometry.ts";
import { photographImageAlt, serializeJsonLd, websiteJsonLd } from "../seo.ts";

const require = createRequire(import.meta.url);
function load(path, mocks) {
  const exports = {};
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(source, { exports, require: name => mocks[name] ?? require(name) });
  return exports;
}
test("homepage descriptions follow the footer, normalize whitespace and ignore legacy SEO text", async () => {
  let data = { footer_text: "  Elliot Mairet is a photographer.\r\n\r\nHe is grateful for you.\t ", seo_title: " Elliot Mairet ", seo_description: "An outdated separate description." };
  const chain = { select: columns => { assert.equal(columns, "footer_text, seo_title"); return chain; }, eq: () => chain, maybeSingle: async () => ({ data }) };
  const content = load("./queries.ts", {
    "@/lib/supabase/public": { createPublicClient: () => ({ from: () => chain }) } });
  let result = await content.getSiteContent();
  assert.equal(result.seoTitle, "Elliot Mairet");
  assert.equal(result.seoDescription, "Elliot Mairet is a photographer. He is grateful for you.");
  assert.equal(result.footerText, data.footer_text);
  for (const footer of ["Updated\nbiography", "A long footer. ".repeat(100), " \n\t ", ""]) {
    data = { ...data, footer_text: footer, seo_title: "  Montréal photography  " };
    result = await content.getSiteContent();
    assert.equal(result.seoTitle, "Montréal photography");
    assert.equal(result.footerText, footer);
    assert.equal(result.seoDescription, footer.replace(/\s+/g, " ").trim());
  }
});

test("unavailable site content uses matching defaults without caching them over recovery", async () => {
  let error = null, data = null;
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data, error }) };
  const content = load("./queries.ts", {
    "@/lib/supabase/public": { createPublicClient: () => ({ from: () => chain }) } });
  for (error of [null, { message: "Database unavailable" }]) {
    const result = await content.getSiteContent();
    assert.equal(result.footerText, content.defaultFooterText);
    assert.equal(result.seoDescription, result.footerText.replace(/\s+/g, " ").trim());
    assert.equal(result.seoDescription, content.defaultSeoDescription);
  }
  error = null;
  data = { footer_text: "Restored biography" };
  assert.equal((await content.getSiteContent()).footerText, data.footer_text);
});

test("the admin page sends the editor a failed read rather than the public fallback, then sends saved content on recovery", async () => {
  let data = null;
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data, error: data ? null : { message: "Offline" } }) };
  const content = load("./queries.ts", {
    "@/lib/supabase/public": { createPublicClient: () => ({ from: () => chain }) } });
  const ContentForm = () => null;
  const { default: page } = load("../../app/(admin)/admin/(workspace)/content/page.tsx", {
    "@/lib/supabase/admin": { requireAdmin: async () => ({}) },
    "@/lib/site-content/queries": content,
    "../../content/content-form": { ContentForm },
    "../../page-heading": { AdminPageHeading: () => null },
  });
  const editorContent = async () => (await page()).props.children.find(child => child?.type === ContentForm).props.initialContent;
  assert.equal(await editorContent(), null);
  data = { footer_text: "Saved biography", seo_title: "Saved title" };
  assert.equal((await editorContent()).footerText, "Saved biography");
});

test("homepage metadata uses the exact site title and footer-derived description across search/social", async () => {
  const description = "Elliot Mairet is a Montreal based photographer from Victoria BC He is grateful for you";
  const title = "Elliot Mairet | Montréal Photographer";
  const { generateMetadata } = load("../../app/(public)/page.tsx", {
    "@/lib/photographs/queries": {
      getPhotographs: async () => [{ filename: "old.jpg" }],
      getPhotographsWithPalettes: async () => [{ filename: "new.jpg" }],
    },
    "@/lib/site-content/queries": { getSiteContent: async () => ({ seoTitle: title, seoDescription: description }) },
    "@/lib/seo": { absoluteUrl: () => "https://elliotmairet.com/", siteName: "Elliot Mairet",
      photographSocialImage: photo => photo.filename }, "./gallery/gallery-view": {},
  });
  const metadata = await generateMetadata();
  assert.equal(metadata.title.absolute, title);
  assert.equal(metadata.openGraph.title, title);
  assert.equal(metadata.twitter.title, title);
  assert.equal(metadata.openGraph.images[0], "new.jpg");
  assert.equal(metadata.twitter.images[0], "new.jpg");
  for (const value of [metadata, metadata.openGraph, metadata.twitter]) assert.equal(value.description, description);
});

test("homepage excludes the photo grid from snippets while preserving descriptive alt text", async () => {
  const photograph = {
    id: "photo-1", filename: "shore.jpg", storagePath: "uploads/shore.jpg",
    altText: "Rocks emerge from clear shallow water beside a wooded shoreline.",
    palette: [{ hex: "#4488aa" }],
  };
  const description = "Elliot Mairet is a Montreal based photographer from Victoria BC He is grateful for you";
  const ContentFrame = () => null;
  const ColourPhotoGallery = () => null;
  const { GalleryView } = load("../../app/(public)/gallery/gallery-view.tsx", {
    "next/cache": { unstable_cache: fn => fn },
    "@/lib/photographs/queries": { getGallerySnapshot: async () => ({ revision: "1", photographs: [photograph] }) },
    "@/lib/photographs/plan-colour-masonry": {
      planColourMasonryLayouts: () => ({ mobile: [[photograph]], desktop: [[photograph]] }),
    },
    "@/lib/photographs/storage": { photographUrl: path => `https://images.example.test/${path}` },
    "@/lib/site-content/queries": { getSiteContent: async () => ({ seoDescription: description }) },
    "@/lib/seo": { photographImageAlt, serializeJsonLd, websiteJsonLd },
    "./content-frame": { ContentFrame },
    "./colour-photo-gallery": { ColourPhotoGallery },
    "./scroll-to-top": { ScrollToTop: () => null },
  });
  const tree = await GalleryView();
  const main = tree.props.children.find(node => node?.type === "main");
  const frame = main.props.children.find(node => node?.type === ContentFrame);
  const grid = frame.props.children;
  assert.equal(main.props["data-nosnippet"], undefined);
  assert.equal(frame.props["data-nosnippet"], undefined);
  assert.equal(grid.type, "div");
  assert.equal(grid.props["data-nosnippet"], "");
  assert.equal(grid.props.children.type, ColourPhotoGallery);
  assert.equal(grid.props.children.props.photographs[0].alt, photograph.altText);
  const structuredData = tree.props.children.find(node => node?.type === "script");
  assert.equal(JSON.parse(structuredData.props.dangerouslySetInnerHTML.__html).description, description);
});

test("masonry plans follow the snapshot revision and bypass shared storage on direct reads", async () => {
  const entries = new Map();
  let revision = "11";
  let photographs = [{ id: "old", palette: [] }, { id: "retained", palette: [] }];
  let plans = 0;
  const { GalleryView } = load("../../app/(public)/gallery/gallery-view.tsx", {
    "next/cache": { unstable_cache: (plan, keys) => async () => {
      const key = JSON.stringify(keys);
      if (!entries.has(key)) entries.set(key, await plan());
      return entries.get(key);
    } },
    "@/lib/photographs/queries": { getGallerySnapshot: async () => ({ revision, photographs }) },
    "@/lib/photographs/plan-colour-masonry": {
      planColourMasonryLayouts(rows) {
        plans++;
        return { mobile: [rows], desktop: [rows] };
      },
    },
    "@/lib/photographs/storage": { photographUrl: () => "/image.jpg" },
    "@/lib/site-content/queries": { getSiteContent: async () => ({ seoDescription: "" }) },
    "@/lib/seo": { photographImageAlt: () => "", serializeJsonLd, websiteJsonLd },
    "./content-frame": {}, "./colour-photo-gallery": {}, "./scroll-to-top": {},
  });
  await GalleryView();
  await GalleryView();
  assert.equal(plans, 1);
  revision = "12";
  photographs = photographs.slice(1);
  await GalleryView();
  assert.equal(plans, 2);
  revision = null;
  await GalleryView();
  await GalleryView();
  assert.equal(plans, 4);
  assert.equal(entries.size, 2);
});

test("only contact/credit footer content is excluded from Google snippets", async () => {
  const { default: PublicLayout } = load("../../app/(public)/layout.tsx", {
    "@/lib/photographs/masonry-geometry": { masonryGap },
    "@/lib/photographs/storage": { photographImageOrigin: () => "https://images.example.test" },
    "@/lib/site-content/queries": { getSiteContent: async () => ({ footerText: "Visible biography" }) },
    "./gallery/index-navigation": { IndexNavigation: () => null },
    "./gallery/gallery-history-refresh": { GalleryHistoryRefresh: () => null },
    "./image-preconnect": { ImagePreconnect: () => null }, "./preview-navigation-bridge": { PreviewNavigationBridge: () => null },
    "./layout.module.css": { default: { page: "public-page" } },
  });
  const tree = await PublicLayout({ children: null });
  const content = tree.props.children.find(node => node.props["data-gallery-page"] === "");
  const footer = content.props.children.find(node => node?.type === "footer");
  const [contacts, biography] = footer.props.children;
  assert.equal(tree.props["data-nosnippet"], undefined);
  assert.equal(footer.props["data-nosnippet"], undefined);
  assert.equal(contacts.props["data-nosnippet"], "");
  assert.equal(biography.props["data-nosnippet"], undefined);
  assert.equal(biography.props.children.props.children, "Visible biography");
});

test("site content action saves footer/title and ignores description fields from older forms", async () => {
  let patch, authorized = 0, invalidations = 0;
  const chain = { update: value => { patch = value; return chain; }, eq: () => chain, select: () => chain,
    maybeSingle: async () => ({ data: { singleton: true }, error: null }) };
  const { updateSiteContentAction } = load("../../app/(admin)/admin/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": {},
    "@/lib/cache-invalidation": { invalidateSiteContent() { invalidations++; } },
    "@/lib/photographs/config": {}, "@/lib/r2/server": {}, "@/lib/r2/variant-keys": {}, "@/lib/supabase/server": {},
    "@/lib/supabase/admin": { requireAdmin: async () => { authorized++; return { supabase: { from: () => chain } }; } },
  });
  const data = new FormData();
  data.set("footerText", "Visible\r\nfooter"); data.set("seoTitle", " Elliot Mairet "); data.set("seoDescription", "x".repeat(321));
  assert.ok((await updateSiteContentAction({}, data)).message);
  assert.equal(patch.footer_text, "Visible\nfooter");
  assert.equal(patch.seo_title, "Elliot Mairet");
  assert.equal(Object.hasOwn(patch, "seo_description"), false);
  assert.ok(Number.isFinite(Date.parse(patch.updated_at)));
  assert.equal(authorized, 1); assert.equal(invalidations, 1);
  data.delete("seoDescription");
  await updateSiteContentAction({}, data);
  assert.equal(Object.hasOwn(patch, "seo_description"), false);
  const before = patch;
  data.set("seoTitle", "x".repeat(121));
  assert.ok((await updateSiteContentAction({}, data)).error);
  assert.equal(patch, before);
  data.set("seoTitle", "Elliot Mairet");
  data.set("footerText", "x".repeat(2001));
  assert.ok((await updateSiteContentAction({}, data)).error);
  assert.equal(patch, before);
});
