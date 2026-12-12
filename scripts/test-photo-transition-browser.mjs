import assert from "node:assert/strict";
import { chromium } from "playwright";

// Run against a local production build. Keep the real router and responsive
// image selection, but control when the browser receives the full photograph.
const origin = `http://127.0.0.1:${Number(process.argv[2] ?? 3000)}`;
const browser = await chromium.launch();
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(5000);
    const requests = [];
    let gate;
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (route.request().resourceType() !== "image") return route.abort();
      if (url.searchParams.get("quality") === "82" || url.pathname.includes("quality=82")) {
        requests.push(url.href);
        await gate.promise;
      }
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240"/></svg>',
      });
    });
    await page.goto(origin, { waitUntil: "networkidle" });
    const hero = page.locator("main button img");
    const wrapper = page.locator("[data-gallery-page]");
    const header = page.getByRole("link", { name: "Elliot Mairet", exact: true });
    const position = await header.boundingBox();
    async function checkHeader() {
      assert.deepEqual(await header.boundingBox(), position, "name stays fixed");
      // Native view-transition snapshots temporarily own hit testing.
      await page.waitForFunction(() => !document.documentElement.matches(":active-view-transition"));
      assert.ok(await header.evaluate(link => {
        const rect = link.getBoundingClientRect();
        return link.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === link;
      }), "name remains visible and clickable");
    }
    for (const from of ["archive", "similar photos"]) {
      gate = Promise.withResolvers();
      requests.length = 0;
      const link = page.locator("main article a:visible").first();
      await link.hover();
      const target = await link.getAttribute("href");
      const exit = await link.evaluate((anchor) => {
        anchor.click();
        return anchor.closest("[data-gallery-page]").getAnimations()
          .map(animation => animation.effect.getTiming().duration);
      });
      assert.deepEqual(exit, [100], "exit starts synchronously with activation");
      await page.waitForURL(origin + target, { waitUntil: "commit" });
      await hero.waitFor({ state: "attached" });
      assert.equal(await hero.evaluate(image => image.complete), false);
      assert.equal(await wrapper.evaluate(el => getComputedStyle(el).opacity), "0");
      await checkHeader();
      gate.resolve();
      await page.waitForFunction(() => document.querySelector("[data-gallery-page]")
        .getAnimations().some(animation => animation.effect.getTiming().duration === 300));
      assert.deepEqual(requests, [await hero.evaluate(image => image.currentSrc)],
        "one responsive request serves both the preload and the page");
      assert.equal(await hero.evaluate(image => image.getAnimations().length), 0,
        "the image must not fade a second time inside the page");
      await checkHeader();
      await wrapper.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      assert.equal(await wrapper.evaluate(el => getComputedStyle(el).opacity), "1");
      assert.equal(await page.evaluate(() => scrollY), 0);
      console.log(`${width}px: ${from} → photo passed`);
    }
    await header.click();
    await page.waitForURL(origin + "/");
    await checkHeader();
    await page.close();
  }
} finally {
  await browser.close();
}
