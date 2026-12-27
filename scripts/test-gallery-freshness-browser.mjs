// Production-mode App Router test with synthetic photographs and loopback-only data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { chromium, webkit } from "playwright";

const palette = [{ hex: "#112233", lightness: 0.3, axisA: 0, axisB: 0, featureSpace: "oklab" }];
const photo = filename => ({
  filename, width: 600, height: 400, year: "2026", imageUrl: `/image.svg?photo=${filename}`, palette,
});
const initial = ["first.jpg", "withdrawn.jpg", "other.jpg"].map(photo);
const paletteRequests = [];
let photographs = initial;
let etag = '"initial"';
let holdCatalogue;
let interrupted;
const fixture = createServer(async (request, response) => {
  if (request.url === "/interrupted.jpg") {
    const { closed } = interrupted;
    response.once("close", () => closed.resolve(response.writableEnded));
    interrupted.started.resolve();
    return;
  }
  if (request.url === "/delayed.svg") {
    await interrupted.release.promise;
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"/>');
    return;
  }
  if (request.url === "/away") {
    response.setHeader("Content-Type", "text/html");
    response.end("<!doctype html><title>Away</title>");
    return;
  }
  if (request.url === "/palettes") {
    const validator = request.headers["if-none-match"];
    const status = validator === etag ? 304 : 200;
    paletteRequests.push({ validator, status });
    response.writeHead(status, { ETag: etag, "Cache-Control": "no-store", "Content-Type": "application/json" });
    response.end(status === 304 ? undefined : JSON.stringify(photographs));
    return;
  }
  if (request.url === "/catalogue") {
    if (holdCatalogue) await holdCatalogue.promise;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(photographs));
    return;
  }
  response.writeHead(404).end();
});

await mkdir("build", { recursive: true });
const cwd = await mkdtemp(resolve("build/gallery-freshness-"));
let server;
let browser;
try {
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const dataOrigin = `http://127.0.0.1:${fixture.address().port}`;
  const env = { PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1" };

  async function put(file, source) {
    const destination = resolve(cwd, file);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, source);
  }
  for (const name of [
    "gallery-history-refresh.tsx", "index-navigation.tsx", "transition-link.tsx", "photo-transition.ts",
    "fading-image.tsx", "image-sizes.ts", "thumbnail-loading.ts", "scroll-to-top.tsx",
    "photo-gallery.tsx", "photo-gallery-columns.ts", "[filename]/full-photograph-image.tsx",
    "[filename]/similar-colour-gallery.tsx", "[filename]/photograph-colour-selection.tsx",
  ]) {
    const destination = resolve(cwd, "app/gallery", name);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(`app/(public)/gallery/${name}`, destination);
  }
  await put("next.config.mjs", "export default {};\n");
  await put("tsconfig.json", JSON.stringify({
    extends: "../../tsconfig.json",
    include: ["app/**/*.ts", "app/**/*.tsx", "app/**/*.jsx"],
    compilerOptions: { types: ["node"], paths: { "@/*": ["./*", "../../*"] } },
  }));
  await put("app/catalogue.js", `
    export async function catalogue() {
      return (await fetch("${dataOrigin}/catalogue", { cache: "no-store" })).json();
    }
  `);
  await put("app/api/gallery/palettes/route.js", `
    export async function GET(request) {
      const etag = request.headers.get("If-None-Match");
      return fetch("${dataOrigin}/palettes", {
        cache: "no-store",
        headers: etag ? { "If-None-Match": etag } : undefined,
      });
    }
  `);
  await put("app/layout.jsx", `
    import { GalleryHistoryRefresh } from "./gallery/gallery-history-refresh";
    import { IndexNavigation } from "./gallery/index-navigation";
    export default function Layout({ children }) {
      return <html lang="en"><body>
        <style>{'nav[aria-label="Photograph colour palette"] button { min-width: 44px; min-height: 44px; }'}</style>
        <IndexNavigation /><GalleryHistoryRefresh />
        <div data-gallery-page="" style={{ minHeight: "2400px" }}>{children}</div>
      </body></html>;
    }
  `);
  await put("app/page.jsx", `
    import { catalogue } from "./catalogue";
    import { ScrollToTop } from "./gallery/scroll-to-top";
    import { TransitionLink } from "./gallery/transition-link";
    export default async function Page() {
      const photos = await catalogue();
      return <main aria-label="Archive">
        <ScrollToTop routeKey="archive" transitionTypes="photo-to-gallery" />
        {photos.map(photo => <TransitionLink key={photo.filename}
          href={"/gallery/" + photo.filename}
          photo={{ src: photo.imageUrl, width: photo.width, height: photo.height }}
          resetScroll transitionType="gallery-to-photo"
        >{photo.filename}</TransitionLink>)}
      </main>;
    }
  `);
  await put("app/gallery/[filename]/page.jsx", `
    import { notFound } from "next/navigation";
    import { catalogue } from "../../catalogue";
    import { FadingImage } from "../fading-image";
    import { heroImageProps } from "../image-sizes";
    import { ScrollToTop } from "../scroll-to-top";
    import { PhotographColourSelection } from "./photograph-colour-selection";
    export default async function Page({ params }) {
      const { filename } = await params;
      const photo = (await catalogue()).find(photo => photo.filename === filename);
      if (!photo) notFound();
      return <main aria-label={filename}>
        <ScrollToTop routeKey={filename} transitionTypes={["gallery-to-photo", "photo-to-photo"]} />
        <PhotographColourSelection key={filename} currentFilename={filename} palette={photo.palette.map(colour => colour.hex)}>
          <FadingImage {...heroImageProps(photo.imageUrl, photo.width, photo.height)} alt={filename} hero />
        </PhotographColourSelection>
      </main>;
    }
  `);
  await put("public/image.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400"/></svg>');

  const next = resolve("node_modules/next/dist/bin/next");
  const build = spawn(process.execPath, [next, "build", "--webpack"], { cwd, env, stdio: "inherit" });
  assert.equal((await once(build, "exit"))[0], 0);
  server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", "0"],
    { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    if (output.includes("Ready")) break;
  }
  const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin, output);

  for (const engine of [chromium, webkit]) {
    photographs = initial;
    etag = '"initial"';
    paletteRequests.length = 0;
    browser = await engine.launch(engine === chromium ? { ignoreDefaultArgs: ["--disable-back-forward-cache"] } : {});
    const reduced = await browser.newPage({ reducedMotion: "reduce" });
    try {
      interrupted = { started: Promise.withResolvers(), closed: Promise.withResolvers(), release: Promise.withResolvers() };
      const abandoned = `${dataOrigin}/interrupted.jpg`;
      const winner = `${dataOrigin}/delayed.svg`;
      photographs = [photo("other.jpg"), { ...photo("delayed.jpg"), imageUrl: winner }];
      if (engine === chromium) photographs.push({ ...photo("interrupted.jpg"), imageUrl: abandoned });
      await reduced.goto(origin, { waitUntil: "networkidle" });
      const heroes = [];
      reduced.on("request", request => {
        if (request.resourceType() === "image") heroes.push(request.url());
      });
      holdCatalogue = Promise.withResolvers();
      // Chromium cancels in-flight image transfers. WebKit can finish them.
      if (engine === chromium) {
        await reduced.getByRole("link", { name: "interrupted.jpg" }).press("Enter");
        await Promise.race([
          interrupted.started.promise,
          new Promise((_, reject) => setTimeout(() => reject(Error("First hero never started")), 5000).unref()),
        ]);
      }
      await Promise.all([
        reduced.waitForRequest(winner, { timeout: 5000 }),
        reduced.evaluate(() => {
          document.querySelector('a[href="/gallery/other.jpg"]').click();
          document.querySelector('a[href="/gallery/delayed.jpg"]').click();
        }),
      ]);
      assert.equal(await reduced.locator("[data-gallery-page]").evaluate(page => page.getAnimations().length), 0);
      if (engine === chromium) {
        const completed = await Promise.race([
          interrupted.closed.promise,
          new Promise(resolve => setTimeout(() => resolve("still downloading"), 3000).unref()),
        ]);
        assert.equal(completed, false, "the interrupted response must close before routing completes");
      }
      const expected = engine === chromium ? [abandoned, winner] : [winner];
      assert.deepEqual(heroes, expected, "rapid selections preload only the last photograph");
      photographs = photographs.filter(photo => photo.imageUrl !== abandoned);
      holdCatalogue.resolve();
      const hero = reduced.locator('main[aria-label="delayed.jpg"] button img');
      assert.equal(await hero.evaluate(image => image.complete), false, "the detail mounts before the transfer finishes");
      interrupted.release.resolve();
      await hero.evaluate(image => image.decode());
      assert.deepEqual(heroes.filter(url => url === winner), [winner], "the destination reuses its activation request");
      await reduced.locator("[aria-busy=false]").waitFor();
      photographs = initial;
      await reduced.goto(origin);
      holdCatalogue = Promise.withResolvers();
      const firstHero = `${origin}/image.svg?photo=first.jpg`;
      await Promise.all([
        reduced.waitForRequest(firstHero, { timeout: 5000 }),
        reduced.getByRole("link", { name: "first.jpg" }).press("Enter"),
      ]);
      assert.equal(await reduced.locator("[data-gallery-page]").evaluate(page => page.getAnimations().length), 0);
      holdCatalogue.resolve();
      await reduced.locator('main[aria-label="first.jpg"] button img').evaluate(image => image.decode());
      assert.deepEqual(heroes.filter(url => url === firstHero), [firstHero], "the reduced-motion destination reuses its activation request");
      await reduced.locator("[aria-busy=false]").waitFor();
      await reduced.goto(origin);
      photographs = initial.filter(photo => photo.filename !== "withdrawn.jpg");
      holdCatalogue = Promise.withResolvers();
      await Promise.all([
        reduced.waitForRequest(`${origin}/image.svg?photo=withdrawn.jpg`, { timeout: 5000 }),
        reduced.getByRole("link", { name: "withdrawn.jpg" }).press("Enter"),
      ]);
      holdCatalogue.resolve();
      await reduced.getByRole("heading", { name: "This page could not be found." }).waitFor();
      assert.equal(await reduced.locator("main button img").count(), 0, "a preload cannot restore a withdrawn detail");
      console.log(`${engine.name()}: rapid selection, preload reuse and withdrawal during reduced-motion navigation passed`);
    } finally {
      interrupted.release.resolve();
      holdCatalogue?.resolve();
      holdCatalogue = undefined;
      await reduced.close();
      photographs = initial;
      paletteRequests.length = 0;
    }
    const page = await browser.newPage({ hasTouch: true });
    page.setDefaultTimeout(5000);
    const routes = [];
    const refreshes = [];
    const imageRequests = [];
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      const url = new URL(request.url());
      assert.ok([origin, dataOrigin].includes(url.origin), `Unexpected origin: ${url.origin}`);
      if (request.headers().rsc === "1") {
        routes.push(url.pathname);
        // Forward can also fetch an evicted page segment. Only refresh() refetches the root.
        const tree = request.headers()["next-router-state-tree"];
        if (tree && JSON.parse(decodeURIComponent(tree))[3] === "refetch") {
          // URLSearchParams would make ?flag and ?flag= indistinguishable.
          refreshes.push(url.pathname + url.search.replace(/[?&]_rsc=[^&]*$/, ""));
        }
      }
      if (url.pathname === "/image.svg") imageRequests.push(url.searchParams.get("photo"));
    });
    await page.addInitScript(() => {
      window.restoredFromBFCache = false;
      window.addEventListener("pageshow", event => { window.restoredFromBFCache = event.persisted; });
      const fetch = window.fetch.bind(window);
      window.paletteStatuses = [];
      window.fetch = async (url, options) => {
        const response = await fetch(url, options);
        if (url === "/api/gallery/palettes") window.paletteStatuses.push(response.status);
        return response;
      };
    });
    await page.goto(origin);

    const archive = page.getByRole("main", { name: "Archive" });
    const first = archive.getByRole("link", { name: "first.jpg" });
    await first.hover();
    await first.focus();
    await first.dispatchEvent("touchstart");
    await page.waitForTimeout(200);
    assert.deepEqual(routes, [], "Viewport and route intent do not prefetch RSC payloads");
    assert.deepEqual(imageRequests, [], "Hero preload starts on activation");
    await page.evaluate(() => scrollTo(0, 600));
    await first.evaluate(link => link.click());

    const detail = page.getByRole("main", { name: "first.jpg" });
    const withdrawn = detail.locator('article a[href="/gallery/withdrawn.jpg"]');
    await withdrawn.waitFor();
    assert.deepEqual(imageRequests.filter(name => name === "first.jpg"), ["first.jpg"]);
    assert.deepEqual(paletteRequests, [{ validator: undefined, status: 200 }]);
    const swatch = detail.getByRole("button", { name: /Find photographs with colours/ });
    const validation = page.waitForResponse(`${origin}/api/gallery/palettes`);
    await swatch.click();
    await validation;
    await page.waitForFunction(() => window.paletteStatuses.length === 2);
    assert.deepEqual(await page.evaluate(() => window.paletteStatuses), [200, 304]);
    await detail.locator("[aria-busy=false]").waitFor();
    assert.deepEqual(paletteRequests.at(-1), { validator: '"initial"', status: 304 });

    const header = page.getByRole("link", { name: "Elliot Mairet" });
    const routeCount = routes.length;
    await header.hover();
    await header.focus();
    await header.dispatchEvent("touchstart");
    await page.waitForTimeout(200);
    assert.equal(routes.length, routeCount, "Index intent does not prefetch the archive");

    photographs = photographs.filter(({ filename }) => filename !== "withdrawn.jpg");
    etag = '"withdrawn"';
    const beforeBack = routes.length;
    await page.goBack();
    await archive.waitFor();
    await archive.locator('a[href="/gallery/withdrawn.jpg"]').waitFor({ state: "detached" });
    assert.ok(routes.slice(beforeBack).includes("/"), "Next's internal Back requests a current archive");
    assert.equal(await page.evaluate(() => scrollY), 600, "Refreshing the restored archive keeps its scroll");

    const beforeForward = paletteRequests.length;
    await page.goForward();
    await detail.locator("[aria-busy=false]").waitFor();
    assert.equal(await withdrawn.count(), 0);
    assert.deepEqual(paletteRequests.slice(beforeForward), [{ validator: '"initial"', status: 200 }]);

    const swatchPressed = await swatch.getAttribute("aria-pressed");
    const beforeAway = paletteRequests.length;
    await page.goto(`${dataOrigin}/away`);
    photographs = [initial[0]];
    etag = '"empty"';
    await page.goBack();
    await detail.getByRole("status").filter({ hasText: "No other photographs match." }).waitFor();
    assert.equal(await detail.locator("article").count(), 0);
    const restored = await page.evaluate(() => window.restoredFromBFCache);
    assert.deepEqual(paletteRequests.slice(beforeAway), [{
      validator: restored ? '"withdrawn"' : undefined, status: 200,
    }]);
    if (restored) {
      assert.equal(await swatch.getAttribute("aria-pressed"), swatchPressed);
    }
    const fixtureReturn = await swatch.getAttribute("aria-pressed");
    const beforePageshow = { routes: routes.length, palettes: paletteRequests.length };
    photographs = [initial[0], initial[2]];
    etag = '"republished"';
    const refreshed = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/gallery/first.jpg" && response.request().headers().rsc === "1";
    });
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await refreshed;
    await detail.locator('article a[href="/gallery/other.jpg"]').waitFor();
    assert.deepEqual(routes.slice(beforePageshow.routes), ["/gallery/first.jpg"]);
    assert.deepEqual(paletteRequests.slice(beforePageshow.palettes), [{ validator: '"empty"', status: 200 }]);
    assert.equal(await swatch.getAttribute("aria-pressed"), fixtureReturn);

    const otherImage = detail.locator('article a[href="/gallery/other.jpg"] img');
    await page.waitForFunction(() => document.querySelector('article a[href="/gallery/other.jpg"] img')?.currentSrc);
    photographs = [initial[0], { ...initial[2], imageUrl: "/image.svg?photo=replacement.jpg" }];
    etag = '"replacement"';
    const replacement = page.waitForResponse(`${origin}/api/gallery/palettes`);
    await swatch.click();
    await replacement;
    await detail.locator('img[data-thumbnail-src*="replacement.jpg"]').waitFor();
    await detail.locator("[aria-busy=false]").waitFor();
    await page.waitForFunction(() => document.querySelector('article a[href="/gallery/other.jpg"] img')?.currentSrc);
    assert.match(await otherImage.evaluate(image => image.currentSrc), /replacement\.jpg/,
      "A new photograph with the same filename replaces its deferred image");

    await header.click();
    await archive.waitFor();
    photographs = photographs.filter(({ filename }) => filename !== "first.jpg");
    etag = '"hero-withdrawn"';
    await page.goBack();
    await page.getByRole("heading", { name: "This page could not be found." }).waitFor();
    assert.equal(await detail.count(), 0, "Back to a withdrawn detail shows the server's not-found response");

    photographs = initial;
    const tagged = "/?utm_source=portfolio";
    await page.goto(origin + tagged);
    const withdrawnLink = archive.getByRole("link", { name: "withdrawn.jpg" });
    const otherLink = archive.getByRole("link", { name: "other.jpg" });
    await withdrawnLink.waitFor();
    const beforeHash = routes.length;
    await page.evaluate(() => {
      history.pushState(null, "", "#about");
      history.back();
    });
    await page.waitForURL(origin + tagged);
    await header.click();
    await page.waitForURL(`${origin}/`);
    await otherLink.waitFor();
    assert.deepEqual(routes.slice(beforeHash), ["/"], "Only the name link requests data, not hash-only Back");

    const beforeQuery = refreshes.length;
    photographs = [initial[0], initial[2]];
    await page.goBack();
    await page.waitForURL(origin + tagged);
    await withdrawnLink.waitFor({ state: "detached" });
    await otherLink.waitFor();
    assert.deepEqual(refreshes.slice(beforeQuery), [tagged], "Back refreshes only the tagged archive");

    photographs = [initial[0]];
    await page.goForward();
    await page.waitForURL(`${origin}/`);
    await otherLink.waitFor({ state: "detached" });
    await first.waitFor();
    assert.equal(await withdrawnLink.count(), 0);
    assert.deepEqual(refreshes.slice(beforeQuery), [tagged, "/"], "Forward refreshes only the untagged archive");

    async function jump(delta) {
      await page.evaluate(delta => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(`history.go(${delta}) did not traverse`)), 5000);
        window.addEventListener("popstate", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
        history.go(delta);
      }), delta);
    }

    await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
    for (const [from, to] of [["/", "/"], ["/?&&", "/"], ["/?flag", "/?flag="]]) {
      photographs = initial;
      await page.goto(origin + from, { waitUntil: "networkidle" });
      if (from === to) {
        await first.click();
        await withdrawn.waitFor();
      }
      if (to === "/") await header.click();
      else await page.evaluate(to => history.pushState(null, "", to), to);
      await page.waitForURL(origin + to);
      await withdrawnLink.waitFor();
      const beforeJump = refreshes.length;
      const distance = from === to ? 2 : 1;
      photographs = [initial[0], initial[2]];
      await jump(-distance);
      await page.waitForURL(origin + from);
      await withdrawnLink.waitFor({ state: "detached" });
      await otherLink.waitFor();
      photographs = [initial[0]];
      await jump(distance);
      await page.waitForURL(origin + to);
      await otherLink.waitFor({ state: "detached" });
      await first.waitFor();
      // Next strips empty query pairs from the RSC request.
      assert.deepEqual(refreshes.slice(beforeJump), [from === "/?&&" ? "/" : from, to],
        `Back and Forward between ${from} and ${to} refresh the destination, not the departure`);
    }

    const firstPath = "/gallery/first.jpg";
    const otherDetail = page.getByRole("main", { name: "other.jpg" });
    for (const from of [firstPath + "?utm=portfolio", firstPath]) {
      photographs = initial;
      etag = '"initial"';
      await page.goto(origin + from);
      await withdrawn.waitFor();
      const beforeFragment = { routes: routes.length, palettes: paletteRequests.length };
      await page.evaluate(() => {
        history.pushState(null, "", "#about");
        history.back();
      });
      await page.waitForURL(origin + from);
      await jump(1);
      await jump(-1);
      await page.waitForURL(origin + from);
      assert.deepEqual({ routes: routes.length, palettes: paletteRequests.length }, beforeFragment,
        "Hash traversal leaves both the hero and the grid alone");
      await detail.locator('article a[href="/gallery/other.jpg"]').click();
      await otherDetail.locator(`article a[href="${firstPath}"]`).click();
      await withdrawn.waitFor();
      await page.waitForURL(origin + firstPath);
      const beforeJump = { routes: refreshes.length, palettes: paletteRequests.length };
      photographs = [initial[0], initial[2]];
      etag = '"withdrawn"';
      await jump(-2);
      await page.waitForURL(origin + from);
      await withdrawn.waitFor({ state: "detached" });
      await detail.locator("[aria-busy=false]").waitFor();
      assert.deepEqual(paletteRequests.slice(beforeJump.palettes), [{ validator: '"initial"', status: 200 }],
        `The restored ${from} validates its matches once`);

      photographs = [initial[2]];
      etag = '"hero-withdrawn"';
      await jump(2);
      await page.getByRole("heading", { name: "This page could not be found." }).waitFor();
      assert.equal(await detail.count(), 0, "Forward cannot restore a withdrawn hero");
      assert.deepEqual(refreshes.slice(beforeJump.routes), [from, firstPath], "Both restored details refresh once");
    }

    photographs = initial;
    etag = '"initial"';
    await page.goto(origin + firstPath);
    await withdrawn.waitFor();
    await detail.locator("[aria-busy=false]").waitFor();
    const beforeNativeHash = { routes: routes.length, palettes: paletteRequests.length };
    await page.evaluate(() => new Promise(resolve => {
      window.addEventListener("hashchange", () => resolve(), { once: true });
      location.hash = "about";
    }));
    assert.deepEqual({ routes: routes.length, palettes: paletteRequests.length }, beforeNativeHash);
    photographs = [initial[0], initial[2]];
    etag = '"withdrawn"';
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await withdrawn.waitFor({ state: "detached" });
    await detail.locator('article a[href="/gallery/other.jpg"]').waitFor();
    assert.deepEqual(routes.slice(beforeNativeHash.routes), [firstPath]);
    assert.deepEqual(paletteRequests.slice(beforeNativeHash.palettes), [{ validator: '"initial"', status: 200 }]);
    assert.equal(page.url(), origin + firstPath + "#about", "Restoration keeps the native fragment");
    assert.deepEqual(errors, []);
    const documentReturn = restored ? "native BFCache" : "full-document and simulated BFCache";
    console.log(`${engine.name()} ${browser.version()}: intent, hero preload, 304, hash-only, query and same-URL history, restored matches, scroll, and ${documentReturn} passed`);
    await browser.close();
    browser = undefined;
  }
} finally {
  await browser?.close();
  server?.kill();
  fixture.close();
  await rm(cwd, { recursive: true, force: true });
}
