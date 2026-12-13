import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(file, mocks = {}, globals = {}) {
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  runInNewContext(source, { exports, require: name => mocks[name] ?? require(name), ...globals });
  return exports;
}
function image() {
  const writes = [];
  return {
    dataset: { thumbnailSrc: "/photo.jpg", thumbnailSrcset: "/small.jpg 320w, /large.jpg 640w" },
    writes,
    set srcset(value) { writes.push(["srcset", value]); },
    set src(value) { writes.push(["src", value]); },
  };
}

test("one shared observer promotes responsive sources only near their real positions and releases targets", () => {
  const observers = [];
  class IntersectionObserver {
    constructor(callback, options) { this.callback = callback; this.options = options; this.observed = []; this.released = []; observers.push(this); }
    observe(target) { this.observed.push(target); }
    unobserve(target) { this.released.push(target); }
  }
  const { observeThumbnail } = load("./thumbnail-loading.ts", {}, { IntersectionObserver });
  const first = image(), later = image();
  const release = observeThumbnail(first);
  observeThumbnail(later);
  assert.equal(observers.length, 1);
  const observer = observers[0];
  assert.equal(observer.options.rootMargin, "300px 0px");
  assert.deepEqual(observer.observed, [first, later]);
  assert.deepEqual(first.writes, []);
  observer.callback([{ isIntersecting: false, target: first }, { isIntersecting: true, target: later }]);
  assert.deepEqual(first.writes, []);
  assert.deepEqual(later.writes, [
    ["srcset", later.dataset.thumbnailSrcset], ["src", later.dataset.thumbnailSrc],
  ], "srcset is installed before src to avoid downloading an unused fallback");
  assert.deepEqual(observer.released, [later]);
  release();
  assert.deepEqual(observer.released, [later, first], "React ref cleanup releases unmounted thumbnails");
  assert.equal(observeThumbnail(null), undefined);
});

test("browsers without IntersectionObserver still receive every source", () => {
  const { observeThumbnail } = load("./thumbnail-loading.ts");
  const thumbnail = image();
  observeThumbnail(thumbnail);
  assert.deepEqual(thumbnail.writes, [
    ["srcset", thumbnail.dataset.thumbnailSrcset], ["src", thumbnail.dataset.thumbnailSrc],
  ]);
});

test("deferred markup keeps dimensions, ref attachment and a no-script fallback; heroes remain immediate", () => {
  const observeThumbnail = () => {};
  const { FadingImage } = load("./fading-image.tsx", {
    "next/image": { getImageProps: props => ({ props: { ...props, loader: undefined, srcSet: "/small.jpg 320w, /large.jpg 640w" } }) },
    "@/lib/photographs/image-loader": { __esModule: true, default() {} },
    "./photo-transition": {}, "./transition-link": {},
    "./thumbnail-loading": { observeThumbnail },
  });
  const props = { alt: "Fictional photo", src: "/photo.jpg", width: 1200, height: 800, sizes: "50vw", loading: "lazy" };
  const [deferred, fallback] = FadingImage(props).props.children;
  assert.equal(deferred.props.src, undefined);
  assert.equal(deferred.props.srcSet, undefined);
  assert.equal(deferred.props["data-thumbnail-src"], props.src);
  assert.equal(deferred.props["data-thumbnail-srcset"], "/small.jpg 320w, /large.jpg 640w");
  assert.equal(deferred.props.ref, observeThumbnail);
  for (const name of ["width", "height", "sizes", "alt"]) assert.equal(deferred.props[name], props[name]);
  assert.equal(fallback.type, "noscript");
  assert.equal(fallback.props.children.props.src, props.src);
  const css = readFileSync(new URL("../../globals.css", import.meta.url), "utf8");
  assert.match(css, /@media \(scripting: none\)[\s\S]*img\[data-deferred-photograph\]\s*\{\s*display: none/);
  for (const immediate of [{ ...props, loading: "eager" }, { ...props, hero: true }]) {
    const [thumbnail, noscript] = FadingImage(immediate).props.children;
    assert.equal(thumbnail.props.src, props.src);
    assert.equal(thumbnail.props["data-thumbnail-src"], undefined);
    assert.equal(noscript, null);
  }
});
