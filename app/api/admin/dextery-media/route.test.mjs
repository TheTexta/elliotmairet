import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const source = compile("./[...path]/route.ts");
const sdk = compile("../../../../lib/dextery-media/dextery-server.ts");
const config = compile("../../../../lib/media/config.ts");
const path = compile("../../../../lib/media/shared-path.ts");
const origin = "https://admin.example.test";
const mediaOrigin = "https://media-api.example.test";
const token = "fixture-elliot-media-token";
const id = "11111111-2222-3333-4444-555555555555";
const base = "/api/admin/dextery-media";

function fixture({ enabled = "true", admin = true, bearer = token, authFailure = false } = {}) {
  const calls = [];
  let authorizations = 0;
  const sdkExports = {}, configExports = {}, pathExports = {}, exports = {};
  runInNewContext(sdk, { exports: sdkExports, URL, URLSearchParams, Response, Headers, TextDecoder, fetch: async (url, options) => {
    calls.push({ url, options });
    return Response.json(url.endsWith("/preview")
      ? { id, status: "ready", playbackUrl: `${mediaOrigin}/preview/elliot/asset/master.m3u8?signature=short-lived` }
      : { items: [], total: 0 }, { headers: { "Set-Cookie": "upstream=private", "Cache-Control": "public" } });
  } });
  runInNewContext(config, { exports: configExports, URL, require: name => { assert.equal(name, "server-only"); return {}; },
    process: { env: { DEXTERY_MEDIA_ENABLED: enabled, DEXTERY_MEDIA_ORIGIN: mediaOrigin, DEXTERY_MEDIA_TOKEN: bearer } },
  });
  runInNewContext(path, { exports: pathExports });
  const mocks = {
    "@/lib/dextery-media/dextery-server": sdkExports,
    "@/lib/media/config": configExports,
    "@/lib/media/shared-path": pathExports,
    "@/lib/supabase/admin": { getAdminSession: async () => {
      authorizations++;
      if (authFailure) throw new Error("Raw private auth failure");
      return admin ? { user: { id: "fixture-admin" } } : null;
    } },
  };
  runInNewContext(source, { exports, Response, URL, require: name => {
    assert.ok(name in mocks, `Unexpected import: ${name}`);
    return mocks[name];
  } });
  const run = (path, method = "GET", body, headers = {}) => exports[method](new Request(`${origin}${base}${path}`, {
    method, ...(method === "POST" ? { body: JSON.stringify(body), headers: { Origin: origin, "Content-Type": "application/json", ...headers } } : { headers }),
  }));
  return { run, calls, get authorizations() { return authorizations; } };
}

test("disabled, missing and failed authorization paths never contact the media service", async () => {
  for (const [options, status, authorizations] of [
    [{ enabled: "false" }, 404, 0],
    [{ admin: false }, 401, 1],
    [{ authFailure: true }, 503, 1],
    [{ bearer: "" }, 503, 1],
  ]) {
    const app = fixture(options);
    const response = await app.run(`/assets/${id}/preview`);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.doesNotMatch(await response.text(), /Raw private auth failure|fixture-elliot-media-token/);
    assert.equal(app.authorizations, authorizations);
    assert.deepEqual(app.calls, []);
  }
});

test("only authorized library routes use the configured upstream and project bearer", async () => {
  const app = fixture();
  const listing = await app.run("/assets?kind=video&limit=24&offset=0&q=Elliot", "GET", undefined, {
    Authorization: "Bearer attacker", Host: "host.example.test", "X-Forwarded-Host": "other.example.test",
  });
  assert.equal(listing.status, 200);
  assert.equal(listing.headers.get("cache-control"), "private, no-store");
  assert.equal(listing.headers.has("set-cookie"), false);
  assert.equal(app.calls[0].url, `${mediaOrigin}/assets?kind=video&limit=24&offset=0&q=Elliot`);
  assert.equal(app.calls[0].options.headers.get("authorization"), `Bearer ${token}`);
  assert.equal(app.calls[0].options.headers.has("x-forwarded-host"), false);
  assert.equal(app.calls[0].options.redirect, "error");
  const preview = await app.run(`/assets/${id}/preview`);
  assert.equal(preview.status, 200);
  assert.match((await preview.json()).playbackUrl, /signature=short-lived$/);
  assert.equal(app.authorizations, 2);
});

test("reject cross-origin mutations and publishing, reject client project overrides, allow multipart control", async () => {
  const app = fixture();
  assert.equal((await app.run(`/assets/${id}/complete`, "POST", {}, { Origin: "https://other.example.test" })).status, 403);
  assert.equal((await app.run(`/assets/${id}/complete`, "POST", {}, { Origin: "null" })).status, 403);
  assert.equal((await app.run(`/assets/${id}/publish`, "POST", { reference: "site/a" })).status, 404);
  assert.equal((await app.run(`/assets/${id}/unpublish`, "POST", { reference: "site/a" })).status, 404);
  assert.equal((await app.run("/assets?project=other")).status, 400);
  const body = { filename: "photo.jpg", contentType: "image/jpeg", size: 42, fingerprint: "fixture-file" };
  const key = { "Idempotency-Key": "fixture-upload-1" };
  assert.equal((await app.run("/assets", "POST", { ...body, project: "other" }, key)).status, 400);
  assert.deepEqual(app.calls, []);
  assert.equal((await app.run("/assets", "POST", body, key)).status, 200);
  assert.equal(app.calls[0].options.headers.get("idempotency-key"), "fixture-upload-1");
  assert.deepEqual(JSON.parse(app.calls[0].options.body), body);
  assert.equal((await app.run(`/assets/${id}/parts`, "POST", { partNumber: 2 })).status, 200);
  assert.deepEqual(JSON.parse(app.calls[1].options.body), { partNumber: 2 });
});
