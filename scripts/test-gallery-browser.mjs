// Finite loopback-only fixture: actual gallery/image components and public CSS.
// No Next server, environment files, catalogue, external images or build output.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import ts from "typescript";
import { chromium, webkit } from "playwright";

import { masonryGap, masonryGeometry, photographAspectRatio } from "../lib/photographs/masonry-geometry.ts";
import { photographImageLoadScript } from "../lib/photographs/image-load-script.ts";
import { thumbnailMargin } from "../app/(public)/gallery/thumbnail-loading.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const gallery = "app/(public)/gallery/";
function compile(relative) {
  return ts.transpileModule(readFileSync(join(root, relative), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}
function load(relative, mocks = {}) {
  const exports = {};
  runInNewContext(compile(relative), { exports, process: { env: {} }, require: name => mocks[name] ?? require(name) });
  return exports;
}
// Outside Next's bundler there is no injected __NEXT_IMAGE_OPTS. Use the same
// Next generator with this repository's actual config, not its default widths.
const { imageConfigDefault, prepareImageConfig } = require("next/dist/shared/lib/image-config");
const { getImgProps } = require("next/dist/shared/lib/get-img-props");
const imgConf = prepareImageConfig({ ...imageConfigDefault, ...load("next.config.ts").default.images });
const fixtureImageLoader = ({ src, width, quality }) => `${src}?width=${width}&quality=${quality}`;
const { FadingImage } = load(gallery + "fading-image.tsx", {
  "next/image": { getImageProps: props => getImgProps(props, { imgConf, defaultLoader: fixtureImageLoader }) },
  "@/lib/photographs/image-loader": { __esModule: true, default: fixtureImageLoader },
  "./photo-transition": {}, "./transition-link": {}, "./thumbnail-loading": {},
});
const { galleryImageSizes } = load(gallery + "image-sizes.ts");
const { ContentFrame } = load(gallery + "content-frame.tsx");
const photographs = Array.from({ length: 273 }, (_, index) => ({
  filename: `fictional-${index}.jpg`, year: index === 0 ? "" : "2026",
  width: [1200, 1200, 800, 1600, 1200][index % 5],
  height: [800, 650, 1200, 900, 800][index % 5],
  imageUrl: `/images/${index}.svg`,
}));
const columns = count => Array.from({ length: count }, (_, column) =>
  photographs.flatMap((_, index) => index % count === column ? [index] : []));
// Different breakpoint orders exercise spatial loading, not DOM-index guessing.
const columnPlans = { mobile: columns(2), desktop: columns(3).map(column => column.toReversed()) };
function markup(eager) {
  const { GalleryItem } = load(gallery + "photo-gallery.tsx", {
    "@/lib/photographs/masonry-geometry": { photographAspectRatio },
    "./fading-image": { FadingImage: props => createElement(FadingImage, eager ? { ...props, loading: "eager" } : props) },
    "./image-sizes": { galleryImageSizes }, "./photo-gallery-columns": {},
    "./transition-link": { TransitionLink: ({ children, href, className }) => createElement("a", { href, className }, children) },
  });
  const { ColourPhotoGallery } = load(gallery + "colour-photo-gallery.tsx", {
    "@/lib/photographs/masonry-geometry": { masonryGap, masonryGeometry },
    "./photo-gallery": { GalleryItem },
    "./colour-photo-gallery.module.css": { __esModule: true, default: { canvas: "canvas", gallery: "gallery", photograph: "photograph" } },
  });
  return renderToStaticMarkup(createElement("div", { className: "page", style: { "--gallery-gap-ratio": masonryGap } },
    createElement(ContentFrame, null,
      createElement("div", { className: "pt-[calc(2*var(--gallery-gap)+1cap)] sm:pt-4" },
        createElement(ColourPhotoGallery, { photographs, columnPlans })))));
}
const css = (await postcss([tailwindcss({ base: root })]).process(
  '@import "./app/globals.css";\n@import "./app/(public)/layout.module.css";\n@import "./app/(public)/gallery/colour-photo-gallery.module.css";',
  { from: join(root, "gallery-fixture.css") },
)).css;
const html = new Map([["/", markup(false)], ["/eager", markup(true)]]);
// Drive the native observer for the static archive's network and geometry checks.
const script = "const exports = {};\n" + compile(gallery + "thumbnail-loading.ts") +
  '\ndocument.querySelectorAll("[data-deferred-photograph]").forEach(exports.observeThumbnail); window.fixtureReady = true;';

function distantPaths(images) {
  return images.filter(image => {
    const box = image.getBoundingClientRect();
    return box.top > innerHeight + 300 || box.bottom < -300;
  }).map(image => new URL(image.dataset.thumbnailSrc, location.href).pathname);
}

async function testMountedThumbnails(browser) {
  // Use the same development React builds as the colour-selection browser fixture.
  const modules = Object.fromEntries(Object.entries({
    react: "react/cjs/react.development.js",
    "react/jsx-runtime": "react/cjs/react-jsx-runtime.development.js",
    "react-dom": "react-dom/cjs/react-dom.development.js",
    "react-dom/client": "react-dom/cjs/react-dom-client.development.js",
    scheduler: "scheduler/cjs/scheduler.development.js",
  }).map(([name, file]) => {
    const [packageName, ...path] = file.split("/");
    return [name, readFileSync(new URL(path.join("/"), pathToFileURL(require.resolve(`${packageName}/package.json`))), "utf8")];
  }));
  Object.assign(modules, {
    "./fading-image": compile(gallery + "fading-image.tsx"),
    "./thumbnail-loading": compile(gallery + "thumbnail-loading.ts"),
    "./photo-transition": "",
    "./transition-link": "",
    "@/lib/photographs/image-loader": "exports.__esModule = true; exports.default = ({ src }) => src;",
    "next/image": `exports.getImageProps = ({ loader, ...props }) => ({
      props: { ...props, srcSet: props.src + " 320w, " + props.src + " 640w" },
    });`,
  });
  const bundle = Object.entries(modules).map(([name, source]) =>
    `${JSON.stringify(name)}: function(module, exports, require) {\n${source}\n}`).join(",\n");
  const content = `(() => {
    const process = { env: { NODE_ENV: "development" } };
    const modules = { ${bundle} }, cache = {};
    window.requireGalleryFixture = function require(name) {
      if (!Object.hasOwn(cache, name)) {
        const module = cache[name] = { exports: {} };
        modules[name](module, module.exports, require);
      }
      return cache[name].exports;
    };
  })();`;

  const context = await browser.newContext({ serviceWorkers: "block" });
  const blocked = [], errors = [];
  try {
    await context.route(/^https?:/, route => {
      blocked.push(route.request().url());
      return route.abort();
    });
    // Separate pages give each capability its own observer singleton.
    for (const withObserver of [true, false]) {
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await page.setContent('<!doctype html><div id="root"></div>');
      await page.addScriptTag({ content });
      await page.evaluate(withObserver => {
        const calls = [], observers = [];
        window.IntersectionObserver = withObserver ? class {
          constructor(callback) { observers.push(callback); }
          observe(target) { calls.push(["observe", target]); }
          unobserve(target) { calls.push(["unobserve", target]); }
        } : undefined;
        const require = window.requireGalleryFixture;
        const { createElement, StrictMode } = require("react");
        const { createRoot } = require("react-dom/client");
        const { flushSync } = require("react-dom");
        const { FadingImage } = require("./fading-image");
        const container = document.querySelector("#root");
        const root = createRoot(container);
        const src = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"/>');
        const srcSet = `${src} 320w, ${src} 640w`;
        const props = { src, loading: "lazy", thumbnail: true, alt: "Fixture thumbnail", width: 640, height: 480, sizes: "100vw" };
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const hasSources = image => image.getAttribute("src") === src && image.getAttribute("srcset") === srcSet;
        const isDeferred = image => !image.hasAttribute("src") && !image.hasAttribute("srcset");
        function mount() {
          flushSync(() => root.render(createElement(StrictMode, null, createElement(FadingImage, props))));
          const image = container.querySelector("[data-deferred-photograph]");
          check(image?.isConnected, "React mounted the deferred thumbnail");
          return image;
        }
        function expectCalls(image, ...actions) {
          const actual = calls.splice(0);
          check(actual.length === actions.length && actual.every(([action, target], i) => action === actions[i] && target === image),
            `Expected ${actions.join(", ")} on the same thumbnail; got ${actual.map(([action]) => action).join(", ")}`);
        }

        try {
          const first = mount();
          if (!withObserver) {
            check(hasSources(first), "Without IntersectionObserver, the mounted ref installs both sources immediately");
            return;
          }
          expectCalls(first, "observe", "unobserve", "observe");
          check(isDeferred(first), "StrictMode replay leaves the thumbnail deferred");
          flushSync(() => root.render(null));
          expectCalls(first, "unobserve");
          check(!first.isConnected && isDeferred(first), "Unmount before intersection releases the still-deferred node");

          const second = mount();
          check(second !== first && isDeferred(second), "Remount creates a fresh deferred image");
          expectCalls(second, "observe", "unobserve", "observe");
          check(observers.length === 1, "The remount reuses the shared observer");
          observers[0]([{ target: second, isIntersecting: true }]);
          check(hasSources(second) && isDeferred(first), "Intersection promotes only the remounted thumbnail's sources");
          expectCalls(second, "unobserve");
        } finally {
          root.unmount();
        }
      }, withObserver);
      await page.close();
    }
    assert.deepEqual(blocked, [], "mounted thumbnail fixture makes no external requests");
    assert.deepEqual(errors, [], "no mounted thumbnail browser errors");
  } finally {
    await context.close();
  }
}

let server, browser;
try {
  server = createServer((request, response) => {
    const path = new URL(request.url, "http://fixture.invalid").pathname;
    if (path === "/fixture.css") {
      response.setHeader("Content-Type", "text/css"); response.end(css);
    } else if (path === "/head.js") {
      response.setHeader("Content-Type", "text/javascript"); response.end(photographImageLoadScript(thumbnailMargin));
    } else if (path === "/fixture.js") {
      response.setHeader("Content-Type", "text/javascript"); response.end(script);
    } else if (html.has(path)) {
      response.setHeader("Content-Type", "text/html");
      response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'none'");
      response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline gallery fixture</title><link rel="stylesheet" href="/fixture.css"><script src="/head.js"></script><body>${html.get(path)}<script defer src="/fixture.js"></script></body></html>`);
    } else { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const engine = process.argv.includes("--webkit") ? webkit : chromium;
  browser = await engine.launch({ timeout: 15_000 });
  await testMountedThumbnails(browser);
  for (const width of [390, 1440]) {
    let baseline;
    for (const eager of [true, false]) {
      const context = await browser.newContext({
        viewport: { width, height: 844 }, serviceWorkers: "block", reducedMotion: "reduce",
      });
      const requests = [], blocked = [], errors = [];
      const gate = Promise.withResolvers();
      const client = Promise.withResolvers();
      try {
        const handleRequest = async route => {
          const url = new URL(route.request().url());
          if (url.origin === origin && /^\/images\/\d+\.svg$/.test(url.pathname)) {
            requests.push(url.pathname);
            await gate.promise;
            const photo = photographs[Number(url.pathname.match(/\d+/)[0])];
            return route.fulfill({
              contentType: "image/svg+xml",
              body: `<svg xmlns="http://www.w3.org/2000/svg" width="${photo.width}" height="${photo.height}"><rect width="100%" height="100%" fill="#aaa"/></svg>`,
            });
          }
          if (url.origin === origin && url.pathname === "/fixture.js") {
            if (!eager) await client.promise;
            return route.continue();
          }
          if (url.origin === origin && ["/", "/eager", "/fixture.css", "/head.js"].includes(url.pathname)) return route.continue();
          blocked.push(url.href); return route.abort();
        };
        await context.route("**/*", handleRequest);
        const page = await context.newPage();
        page.setDefaultTimeout(5_000);
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(origin + (eager ? "/eager" : "/"), { waitUntil: "commit", timeout: 10_000 });
        if (!eager) {
          await page.waitForFunction(() => {
            const articles = [...document.querySelectorAll("article")];
            return articles.length === 273 && articles.every(article => {
              const box = article.getBoundingClientRect();
              return box.top >= innerHeight || box.bottom <= 0 || article.querySelector("img").srcset;
            });
          });
          assert.equal(await page.evaluate(() => window.fixtureReady), undefined);
          const premature = await page.locator("img[data-deferred-photograph][srcset]").evaluateAll(distantPaths);
          assert.deepEqual(premature, [], "distant thumbnails stay deferred before the client loads");
          client.resolve();
        }
        await page.waitForFunction(() => window.fixtureReady);
        await page.waitForFunction(() => getComputedStyle(document.querySelector(".canvas")).containerType === "inline-size");
        const geometry = () => page.locator("article").evaluateAll(nodes => nodes.map(node => {
          const box = node.getBoundingClientRect();
          return [box.x, box.y, box.width, box.height];
        }));
        const before = await geometry();
        assert.equal(before.length, 273, "one complete server-rendered archive");
        gate.resolve();
        await page.waitForLoadState("networkidle", { timeout: 10_000 });
        assert.deepEqual(await geometry(), before, "image loading never shifts a reserved slot");
        const visibleImages = () => page.locator("article img").evaluateAll(images =>
          images.filter(image => {
            const box = image.getBoundingClientRect();
            return box.top < innerHeight && box.bottom > 0;
          }).map(image => ({ loaded: image.complete && image.naturalWidth > 0, loading: image.loading })));
        const visible = await visibleImages();
        assert.ok(visible.length > 0 && visible.every(image => image.loaded), "every visible image loads");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "no horizontal overflow");
        assert.equal(await page.locator("article a").count(), 273, "all links stay present and keyboard-accessible");
        assert.match(await page.locator('a[href="/gallery/fictional-0.jpg"] img').getAttribute("alt"), /^Archive photograph \d+$/);
        if (eager) {
          baseline = before;
          assert.equal(requests.length, 273, "fixture reproduces the original eager archive");
        } else {
          assert.equal(new Set(requests).size, requests.length, "attaching observers never duplicates a thumbnail request");
          assert.deepEqual(before, baseline, "lazy policy preserves every desktop/mobile position and dimension");
          assert.ok(requests.length < (width === 390 ? 40 : 80), `${width}px: ${requests.length} requests exceeds initial budget`);
          assert.ok(await page.locator('img[loading="eager"]').count() <= 4, "only the leading breakpoint union is eager");
          console.log(`${width}x844: ${visible.length} visible, ${requests.length}/273 initially requested; geometry unchanged`);
          const initial = requests.length;
          const spatialLast = await page.locator("article img").evaluateAll(images =>
            images.reduce((last, image, index) => !image.getAttribute("src") &&
              (last < 0 || image.getBoundingClientRect().top > images[last].getBoundingClientRect().top) ? index : last, -1));
          assert.ok(spatialLast >= 0, "there are deferred photographs to scroll to");
          await page.locator("article").nth(spatialLast).scrollIntoViewIfNeeded();
          await page.waitForFunction(index => {
            const image = document.querySelectorAll("article img")[index];
            return image.getAttribute("src") && image.complete && image.naturalWidth > 0;
          }, spatialLast);
          await page.waitForLoadState("networkidle", { timeout: 10_000 });
          assert.ok(requests.length > initial, "scrolling loads deferred images");
          const deepY = await page.evaluate(() => scrollY);
          assert.ok(deepY > 2 * page.viewportSize().height, "reload starts deep in the archive");
          const distant = await page.locator("img[data-deferred-photograph]").evaluateAll(distantPaths);
          requests.length = 0;
          await page.evaluate(() => location.reload());
          await page.waitForFunction(() => performance.getEntriesByType("navigation")[0]?.type === "reload" && window.fixtureReady);
          await page.waitForLoadState("networkidle", { timeout: 10_000 });
          assert.equal(await page.evaluate(() => scrollY), deepY, "reload restores the archive position");
          const restored = await visibleImages();
          assert.ok(restored.length > 0 && restored.every(image => image.loaded), "every restored image loads");
          assert.ok(requests.length > 0, "reload requests fresh images");
          assert.deepEqual(requests.filter(path => distant.includes(path)), [], "reload skips distant deferred thumbnails");
          console.log(`${width}x844: ${requests.length} requests on reload at y=${deepY}`);
          await page.locator("article a").last().focus();
          assert.equal(await page.locator("article a").last().evaluate(link => document.activeElement === link), true,
            "deferred links remain focusable without a load-more interaction");
          if (width === 390) {
            const widths = [256, 320, 384, 480, 640, 768, 960, 1200, 1600, 2048, 2560, 3200, 3840, 5120];
            const sources = await page.locator("article img").evaluateAll(images => images.map(image => ({
              src: image.dataset.thumbnailSrc ?? image.getAttribute("src"),
              srcset: image.dataset.thumbnailSrcset ?? image.srcset,
              sizes: image.sizes,
            })));
            for (const { src, srcset, sizes } of sources) {
              assert.equal(sizes, galleryImageSizes);
              const path = srcset.split("?")[0];
              assert.equal(src, `${path}?width=640&quality=74`);
              assert.equal(srcset, widths.map(width => `${path}?width=${width}&quality=74 ${width}w`).join(", "));
            }
            const noScript = await browser.newContext({
              viewport: { width, height: 844 }, javaScriptEnabled: false, serviceWorkers: "block",
            });
            try {
              await noScript.route("**/*", handleRequest);
              const fallback = await noScript.newPage();
              await fallback.goto(origin, { waitUntil: "networkidle", timeout: 10_000 });
              const bounds = await fallback.locator("article").evaluateAll(nodes => nodes.map(node => {
                const box = node.getBoundingClientRect();
                return [box.x, box.y, box.width, box.height];
              }));
              assert.deepEqual(bounds, baseline, "no-script fallback preserves the same layout");
              assert.equal(await fallback.locator("article img:visible").count(), 273,
                "no-script fallback shows exactly one image in each slot");
              assert.equal(await fallback.locator("article img:visible").evaluateAll(images =>
                images.every(image => image.complete && image.naturalWidth > 0)), true);
              const fallbacks = await fallback.locator("article noscript img").evaluateAll(images =>
                images.map(image => [image.getAttribute("src"), image.getAttribute("srcset"), image.getAttribute("sizes")]));
              assert.equal(fallbacks.length, photographs.length - 4, "only the four fixture leaders omit the fallback");
              for (const [src, srcset, sizes] of fallbacks) {
                assert.match(src, /^\/images\/\d+\.svg\?width=640&quality=74$/);
                assert.equal(srcset, null);
                assert.equal(sizes, null);
              }
            } finally { await noScript.close(); }
          }
        }
        assert.deepEqual(blocked, [], "no external or unexpected requests");
        assert.deepEqual(errors, [], "no browser errors");
      } finally {
        client.resolve();
        gate.resolve();
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
}
if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "elliot.gallery" }));
