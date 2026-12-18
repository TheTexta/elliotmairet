import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("./photo-transition.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const transition = {};
runInNewContext(source, {
  exports: transition,
  require: () => ({}), // The outgoing navigation's imports are unused by these tests.
  matchMedia: () => ({ matches: false }),
});

function detailImage() {
  const animations = [];
  const page = {
    inert: false,
    style: {
      removeProperty(name) { delete this[name]; },
    },
    animate(frames, duration) {
      animations.push({ opacity: Array.from(frames, frame => frame.opacity), duration });
    },
  };
  const decoding = Promise.withResolvers();
  const image = { complete: false, dataset: {}, closest: () => page, decode: () => decoding.promise };
  return { animations, decoding, image, page };
}

test("the detail stays hidden during a responsive source change but becomes usable if the final image fails", async () => {
  const { animations, decoding, image, page } = detailImage();
  transition.preparePhotoPage(image);
  const firstReveal = transition.revealPhotoPage(image);
  decoding.reject(new Error("Responsive source changed during decode"));
  await firstReveal;

  assert.equal(page.inert, true);
  assert.equal(page.style.opacity, "0");
  assert.equal(animations.length, 0);

  image.complete = true;
  image.decode = async () => { throw new Error("Replacement image failed to decode"); };
  await transition.revealPhotoPage(image);

  assert.equal(page.inert, false, "Links must be usable even when the image fails");
  assert.equal(page.style.opacity, undefined);
  assert.deepEqual(animations, [{ opacity: [0, 1], duration: 300 }]);
});

test("a decode that settles after cleanup cannot animate a stale detail page", async () => {
  const { animations, decoding, image, page } = detailImage();
  const cleanup = transition.preparePhotoPage(image);
  const reveal = transition.revealPhotoPage(image);
  cleanup();
  decoding.resolve();
  await reveal;

  assert.equal(page.inert, false);
  assert.equal(page.style.opacity, undefined);
  assert.equal(image.dataset.pageFade, undefined);
  assert.equal(animations.length, 0);
});
