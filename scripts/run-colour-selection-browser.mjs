import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";

import { createColourSelectionFixture } from "./test-colour-selection-browser.mjs";

let fixture;
let browser;
const blocked = [];
const screenshots = process.env.COLOUR_TEST_SCREENSHOTS;
try {
  fixture = await createColourSelectionFixture();
  const engine = process.argv.includes("--webkit") ? webkit : chromium;
  const tab = engine === webkit && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  browser = await engine.launch({ timeout: 15_000 });
  console.log(`Colour browser: ${engine.name()} ${browser.version()}; fixture ${fixture.url}`);
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 }, reducedMotion, hasTouch: true,
      serviceWorkers: "block", acceptDownloads: false,
    });
    try {
      const thumbnails = [];
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin === fixture.url && ["/", "/fixture.js", "/fixture.css"].includes(url.pathname)) {
          await route.continue();
        } else if (url.origin === fixture.url && url.pathname.startsWith("/thumb/")) {
          thumbnails.push(url.href);
          await route.fulfill({
            contentType: "image/svg+xml", headers: { "Cache-Control": "no-store" },
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"/>',
          });
        } else {
          blocked.push(route.request().url());
          await route.abort("blockedbyclient");
        }
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(fixture.url, { waitUntil: "load", timeout: 10_000 });
      await page.waitForFunction(() => window.testResults, undefined, { timeout: 30_000 });
      const results = await page.evaluate(() => window.testResults);
      assert.equal(results.failed, undefined, JSON.stringify(results, null, 2));
      assert.ok(results.passed > 0, "Mounted suite must run assertions");
      console.log(`${reducedMotion}: ${results.passed} mounted assertions passed`);

      const swatch = page.getByRole("navigation", { name: "Photograph colour palette" }).getByRole("button").first();
      assert.equal(await swatch.evaluate(button => getComputedStyle(button).transitionProperty),
        reducedMotion === "reduce" ? "all" : "scale", "No second transform transition on swatches");
      assert.equal(await swatch.evaluate(button => getComputedStyle(button).animationName),
        reducedMotion === "reduce" ? "none" : "swatch-reveal");
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const prefix = `/thumb/${width}/`;
        const { validation, swap, row, requests } = await page.evaluate(prefix =>
          window.colourFixture.switchThumbnails(prefix), prefix);
        assert.equal(row.length, width === 390 ? 2 : 3);
        assert.ok(swap > validation);
        for (const src of row) {
          assert.match(src, width === 390 ? /width=256&quality=74$/ : /width=320&quality=74$/);
          assert.equal(thumbnails.filter(url => url === src).length, 1, `One request for ${src}`);
        }
        assert.ok(requests.every(({ startTime }) => startTime >= validation), "No image before validation");
        if (reducedMotion !== "reduce") {
          assert.deepEqual(requests.filter(({ startTime }) => startTime < swap).map(({ name }) => name).sort(),
            row.sort(), "Only the responsive first row starts during the exit");
        }
      }
      if (reducedMotion !== "reduce") {
        await page.evaluate(() => window.colourFixture.switchThumbnails("/thumb/interrupted/", "interrupt"));
        const interrupted = () => thumbnails.filter(url => url.includes("/thumb/interrupted/"));
        assert.equal(interrupted().length, 2);
        await page.setViewportSize({ width: 1600, height: 844 });
        await page.waitForFunction(() => document.querySelectorAll("[data-colour-results] > div").length === 3);
        await page.waitForTimeout(300);
        assert.equal(interrupted().length, 2, "Resize must not request larger copies of withdrawn matches");
      }
      await page.evaluate(() => window.colourFixture.switchThumbnails("/thumb/offscreen/", "offscreen"));
      assert.ok(!thumbnails.some(url => url.includes("/thumb/offscreen/light-0.jpg")), "No distant first row");
      await page.evaluate(() => scrollTo(0, 0));
      await page.evaluate(() => window.colourFixture.preview("stale"));
      let previousLinks;
      const geometry = () => page.locator("#root article a").evaluateAll(links => links.map(link => {
        const { top, height } = link.getBoundingClientRect();
        return [link.pathname, top + scrollY, height];
      }));
      const pendingImages = page.locator("#root article img:not([src])");
      let wideGeometry;
      for (const width of [1440, 390, 680, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForFunction(columns => new Set([...document.querySelectorAll("#root article")]
          .map(item => item.offsetLeft)).size === columns, width < 768 ? 2 : 3);
        const results = page.locator("#root article a");
        assert.equal(await results.count(), 36);
        assert.equal(await results.filter({ visible: true }).count(), 36);
        const links = await results.evaluateAll(nodes => nodes.map(node => node.pathname).sort());
        assert.equal(new Set(links).size, 36);
        if (previousLinks) assert.deepEqual(links, previousLinks, "Resizing preserves the matches");
        previousLinks = links;
        if (wideGeometry && width === 1440) {
          assert.ok(await pendingImages.count(), "Remounted images are pending");
          assert.deepEqual(await geometry(), wideGeometry, "Returning to desktop reserves pending result slots");
        }
        await pendingImages.evaluateAll(images => Promise.all(images.map(image => {
          image.loading = "eager";
          image.src = document.querySelector("#root figure img").src;
          return image.decode();
        })));
        if (width === 1440) {
          if (wideGeometry) assert.deepEqual(await geometry(), wideGeometry, "Decoding results leaves their slots unchanged");
          else wideGeometry = await geometry();
        }
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => window.colourFixture.preview("loading"));
      const scales = () => page.locator("#root nav button").evaluateAll(async buttons => {
        await Promise.all(buttons.flatMap(button => button.getAnimations().map(animation => animation.finished)));
        return buttons.map(button => Math.round(100 * button.getBoundingClientRect().width / button.offsetWidth));
      });
      assert.deepEqual(await scales(), [50, 50]);
      await swatch.tap();
      await page.waitForSelector("#root nav button[aria-pressed=true]");
      assert.deepEqual(await scales(), [100, 25]);

      await page.evaluate(() => window.colourFixture.preview("error"));
      await page.locator("#root nav button").first().focus();
      await page.keyboard.press(tab);
      assert.equal(await page.locator("#root nav button").last().evaluate(button =>
        document.activeElement === button && getComputedStyle(button).outlineStyle === "solid"), true, "Tab focuses a visible swatch");
      await page.keyboard.press(tab);
      const retry = page.locator("#root button[aria-disabled]");
      assert.equal(await retry.evaluate(button => document.activeElement === button), true, "Tab reaches Retry");
      assert.equal(await retry.evaluate(button => getComputedStyle(button).outlineStyle), "solid", "Keyboard focus has visible outline");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      assert.equal(await retry.getAttribute("aria-disabled"), "true");
      assert.equal(await retry.evaluate(button => document.activeElement === button), true, "Pending Retry retains focus");
      assert.equal(await page.evaluate(() => window.colourFixture.requests()), 2, "Repeated native keyboard Retry is suppressed");
      await page.evaluate(() => window.colourFixture.resolve());
      await page.waitForSelector("#root [aria-busy=false]");
      console.log(`${reducedMotion}: native keyboard Retry, focus and duplicate suppression passed`);

      for (const { width, textPercent } of [
        { width: 320, textPercent: 100 },
        { width: 1280, textPercent: 100 },
        { width: 320, textPercent: 200 },
      ]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(percent => { document.documentElement.style.fontSize = percent + "%"; }, textPercent);
        for (const state of ["loading", "error", "empty", "stale"]) {
          await page.evaluate(state => window.colourFixture.preview(state), state);
          const geometry = await page.evaluate(() => {
            const status = document.querySelector("#root [role=status]");
            const button = document.querySelector("#root button[aria-disabled]");
            const bounds = status.getBoundingClientRect();
            return {
              overflow: document.documentElement.scrollWidth > innerWidth,
              contained: bounds.left >= 0 && bounds.right <= innerWidth,
              fontSize: parseFloat(getComputedStyle(status).fontSize),
              buttonHeight: button?.getBoundingClientRect().height,
              buttonWidth: button?.getBoundingClientRect().width,
              photoPresent: Boolean(document.querySelector("#root figure img")),
              statuses: document.querySelectorAll("#root [role=status]").length,
              unexpected: window.colourFixture.unexpectedFetches,
            };
          });
          assert.equal(geometry.overflow, false, `${state}: no overflow at ${width}px/${textPercent}% text`);
          assert.equal(geometry.contained, true);
          assert.equal(geometry.photoPresent, true);
          assert.equal(geometry.statuses, 1);
          assert.ok(geometry.fontSize >= 14);
          if (state === "error" || state === "stale") {
            assert.ok(geometry.buttonHeight >= 44 && geometry.buttonWidth >= 44, "Retry has a sufficiently sized target");
          }
          assert.deepEqual(geometry.unexpected, []);
          if (screenshots && reducedMotion === "reduce") {
            await page.screenshot({ path: join(screenshots, `${state}-${width}-${textPercent}.png`), fullPage: true });
          }
        }
      }
      assert.deepEqual(errors, [], "No uncaught browser errors");
      assert.deepEqual(blocked, [], "No unexpected runtime network requests (blocked before sending)");
      console.log(`${reducedMotion}: loading/error/empty/stale at 320px, desktop and 200% text passed`);
    } finally {
      await context.close();
    }
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } finally { await fixture?.close(); }
}
if (process.env.DEX_EVIDENCE_DIR && !process.exitCode) console.log("DEX_COMPLETE " + JSON.stringify({ id: "elliot.colour" }));
