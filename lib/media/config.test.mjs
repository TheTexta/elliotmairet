import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const configSource = readFileSync(new URL("./config.ts", import.meta.url), "utf8");
function load(source, mocks, globals = {}) {
  const exports = {};
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: "fixture.tsx",
  }).outputText;
  runInNewContext(compiled, { exports, ...globals, require: name => {
    assert.ok(name in mocks, `Unexpected import: ${name}`);
    return mocks[name];
  } });
  return exports;
}
const configFor = env => load(configSource, { "server-only": {} }, { process: { env } });

test("the server-only switch is default-off and enables only the exact literal true", () => {
  assert.match(configSource, /^import "server-only";/);
  for (const value of [undefined, "", "false", "0", "1", "TRUE", " true", "true ", true]) {
    assert.equal(configFor({ CMS_MEDIA_DELETE_ENABLED: value }).isMediaDeletionEnabled(), false);
  }
  assert.equal(configFor({ NEXT_PUBLIC_CMS_MEDIA_DELETE_ENABLED: "true" }).isMediaDeletionEnabled(), false);
  assert.equal(configFor({ CMS_MEDIA_DELETE_ENABLED: "true" }).isMediaDeletionEnabled(), true);
});

test("the Media page preserves the complete inspection payload in default-off and enabled fixtures", async () => {
  const pageSource = readFileSync(new URL("../../app/(admin)/admin/(workspace)/media/page.tsx", import.meta.url), "utf8");
  const inventory = { items: [{ id: "synthetic-review", files: [{ path: "uploads/fixture.jpg" }, { path: "__image-sources/fixture.webp" }], references: [{ id: "synthetic-photo" }], job: { operation: "upload" } }], issues: [] };
  for (const env of [{}, { CMS_MEDIA_DELETE_ENABLED: "false" }, { CMS_MEDIA_DELETE_ENABLED: "true" }]) {
    const calls = [], supabase = {};
    const element = (type, props) => ({ type, props });
    const page = load(pageSource, {
      "react/jsx-runtime": { jsx: element, jsxs: element },
      "@/lib/media/config": configFor(env),
      "@/lib/media/server": { readMediaInventory: async client => { assert.equal(client, supabase); calls.push("inventory"); return inventory; } },
      "@/lib/supabase/admin": { requireAdmin: async () => { calls.push("auth"); return { supabase }; } },
      "../../page-heading": { AdminPageHeading: "page-heading" },
      "../../media/media-library": { MediaLibrary: "media-library" },
    });
    const tree = await page.default();
    const library = tree.props.children.find(child => child.type === "media-library");
    assert.equal(library.props.inventory, inventory, "Files, references, reservations and errors are not stripped when deletion is disabled");
    assert.equal(library.props.deletionEnabled, env.CMS_MEDIA_DELETE_ENABLED === "true");
    assert.deepEqual(calls, ["auth", "inventory"], "Inspection is never gated by the deletion switch");
  }
});
