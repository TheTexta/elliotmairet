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
  const credentials = { DEXTERY_MEDIA_ORIGIN: "https://media-api.example.test", DEXTERY_MEDIA_TOKEN: "fixture-media-bearer" };
  for (const env of [
    {}, { CMS_MEDIA_DELETE_ENABLED: "true" }, credentials,
    { ...credentials, DEXTERY_MEDIA_ENABLED: "TRUE" },
    { DEXTERY_MEDIA_ENABLED: "true" },
    { ...credentials, DEXTERY_MEDIA_ENABLED: "true" },
  ]) {
    const calls = [], supabase = {};
    const element = (type, props) => ({ type, props });
    const page = load(pageSource, {
      "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "fragment" },
      "@/lib/media/config": load(configSource, { "server-only": {} }, { process: { env }, URL }),
      "@/lib/media/server": { readMediaInventory: async client => { assert.equal(client, supabase); calls.push("inventory"); return inventory; } },
      "@/lib/supabase/admin": { requireAdmin: async () => { calls.push("auth"); return { supabase }; } },
      "../../page-heading": { AdminPageHeading: "page-heading" },
      "../../media/media-library": { MediaLibrary: "media-library" },
      "../../media/shared-media-library": { SharedMediaLibrary: "shared-media-library" },
    });
    const tree = await page.default();
    const library = tree.props.children.find(child => child?.type === "media-library");
    assert.equal(library.props.inventory, inventory, "Files, references, reservations and errors are not stripped when deletion is disabled");
    assert.equal(library.props.deletionEnabled, env.CMS_MEDIA_DELETE_ENABLED === "true");
    assert.deepEqual(calls, ["auth", "inventory"], "Inspection is never gated by the deletion switch");
    const html = JSON.stringify(tree);
    assert.equal(html.includes("shared-media-library"), env.DEXTERY_MEDIA_ENABLED === "true" && Boolean(env.DEXTERY_MEDIA_TOKEN));
    assert.equal(html.includes("Shared media is not configured."), env.DEXTERY_MEDIA_ENABLED === "true" && !env.DEXTERY_MEDIA_TOKEN);
    assert.ok(!html.includes(credentials.DEXTERY_MEDIA_ORIGIN) && !html.includes(credentials.DEXTERY_MEDIA_TOKEN), "Credentials never enter the rendered tree");
  }
});

test("shared media config accepts only a canonical HTTPS origin and server bearer under the exact flag", () => {
  const enabled = { DEXTERY_MEDIA_ENABLED: "true", DEXTERY_MEDIA_TOKEN: "fixture-media-bearer" };
  const config = env => load(configSource, { "server-only": {} }, { process: { env }, URL }).sharedMediaConfiguration();
  for (const origin of ["http://media.example.test", "https://media.example.test/assets", "https://user@media.example.test", "https://media.example.test?project=other", "https://media.example.test/#token"]) {
    assert.equal(config({ ...enabled, DEXTERY_MEDIA_ORIGIN: origin }), null);
  }
  assert.equal(config({ ...enabled, DEXTERY_MEDIA_ORIGIN: "https://media.example.test", DEXTERY_MEDIA_TOKEN: "bearer extra" }), null);
  assert.equal(config({ ...enabled, DEXTERY_MEDIA_ORIGIN: "https://media.example.test/" })?.origin, "https://media.example.test");
});
