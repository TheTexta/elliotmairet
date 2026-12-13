import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { buildMediaInventory as assembleMediaInventory, mediaDerivativePath, parseMediaRegistry, safeMediaPath } from "./inventory.ts";
import { imageDeliverySourceKey } from "../r2/image-source.ts";

const require = createRequire(import.meta.url);
const id = "00000000-0000-4000-8000-000000000011";
const otherId = "00000000-0000-4000-8000-000000000012";
const path = `uploads/${id}.jpg`, staging = `staging/${id}.jpg`;
const date = "2026-12-01T00:00:00.000Z", future = "2099-12-01T00:00:00.000Z";
const job = (options = {}) => ({ photograph_id: id, storage_path: path, storage_provider: "r2", operation: "upload", not_before: date, updated_at: date, ...options });
const file = (options = {}) => ({ store: "r2-published", path, bytes: 2000, modified: date, version: "fixture-v1", ...options });
const registry = (options = {}) => ({ photographs: [], jobs: [job()], ...options });
const photo = (options = {}) => ({ id, storage_path: path, filename: "Fixture photograph.jpg", ...options });
const scopes = { "r2-published": "a".repeat(64), "r2-staging": "b".repeat(64) };
const buildMediaInventory = (registry, objects, issues = [], targets = scopes) => assembleMediaInventory(registry, objects, issues, targets);

test("registry requires the full versioned, well-formed ownership/reference snapshot", () => {
  assert.equal(parseMediaRegistry({ version: 1, ...registry() }).jobs.length, 1);
  for (const value of [
    null, { ...registry() }, { version: 1, photographs: null, jobs: [] },
    { version: 1, ...registry({ jobs: [job(), job()] }) },
    { version: 1, ...registry({ jobs: [job({ storage_provider: "unknown" })] }) },
    { version: 1, ...registry({ jobs: [job({ photograph_id: null })] }) },
    { version: 1, ...registry({ jobs: [job({ not_before: "invalid" })] }) },
    { version: 1, ...registry({ photographs: [photo(), photo()] }) },
  ]) assert.throws(() => parseMediaRegistry(value));
  for (const value of ["../file.jpg", "a//b.jpg", "staging/%2e%2e/file", "file\0.jpg", "a\\b", ""]) assert.equal(safeMediaPath(value), false);
});

test("unused original and deterministic derivative form one owned removal manifest", () => {
  assert.equal(mediaDerivativePath(path), imageDeliverySourceKey(path));
  const result = buildMediaInventory(registry(), [file(), file({ path: mediaDerivativePath(path) })]);
  assert.equal(result.issues.length, 0);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].status, "unused");
  assert.equal(result.items[0].files.length, 2);
  assert.match(result.items[0].fingerprint, /^[a-f0-9]{64}$/);
});

test("catalogue originals, legacy copies, delivery sources and same-ID staging are never unused", () => {
  const jobs = [job(), job({ storage_path: staging })];
  const result = buildMediaInventory(registry({ photographs: [photo()], jobs }), [
    file(), file({ store: "supabase" }), file({ store: "r2-staging", path: staging }),
    file({ path: mediaDerivativePath(path) }),
  ]);
  assert.equal(result.items.length, 3);
  for (const item of result.items) {
    assert.equal(item.status, "referenced");
    assert.equal(item.fingerprint, null);
  }
  const direct = buildMediaInventory(registry({ photographs: [photo({ id: otherId, storage_path: mediaDerivativePath(path) })] }), [file()]);
  assert.equal(direct.items.find(item => item.path === path).status, "referenced");
});

test("active related reservations block staged and published files, not just a matching path", () => {
  const result = buildMediaInventory(registry({ jobs: [job(), job({ storage_path: staging, not_before: future })] }), [file(), file({ path: staging, store: "r2-staging" })]);
  assert.ok(result.items.every(item => item.status === "waiting" && item.fingerprint === null));
});

test("unknown originals, orphan derivatives, ownership mismatches and missing usage fail closed", () => {
  const orphan = file({ path: mediaDerivativePath("untracked.jpg") });
  const result = buildMediaInventory(registry({ jobs: [] }), [file(), orphan]);
  assert.ok(result.items.every(item => item.status === "unknown" && item.fingerprint === null));
  assert.equal(buildMediaInventory(registry({ jobs: [job({ photograph_id: otherId })] }), [file()]).items[0].status, "unknown");
  for (const issues of [["R2 unavailable"], ["Usage unavailable"], ["Legacy list truncated"]]) {
    assert.equal(buildMediaInventory(registry(), [file()], issues).items[0].status, "unknown");
  }
  const invalid = buildMediaInventory(registry(), [file(), file({ bytes: NaN, path: "bad.jpg" })]);
  assert.ok(invalid.issues.length);
  assert.equal(invalid.items[0].fingerprint, null);
});

test("manifest changes require a new confirmation; missing files retain cleanup resolution", () => {
  const original = buildMediaInventory(registry(), [file()]).items[0].fingerprint;
  for (const files of [[file({ version: "v2" })], [file({ bytes: 100 })], [file(), file({ path: mediaDerivativePath(path) })], []]) {
    assert.notEqual(buildMediaInventory(registry(), files).items[0].fingerprint, original);
  }
  for (const files of [[file()], []]) {
    const before = buildMediaInventory(registry(), files).items[0];
    const after = buildMediaInventory(registry(), files, [], { ...scopes, "r2-published": "c".repeat(64) }).items[0];
    assert.notEqual(before.fingerprint, after.fingerprint, "Account/bucket changes invalidate even empty manifests");
    assert.equal(buildMediaInventory(registry(), files, [], {}).items[0].status, "unknown");
  }
});

test("legacy Supabase Media is inspect-only even with complete ownership, expired reservations or no remaining files", () => {
  for (const [jobs, files, photographs] of [
    [[], [file({ store: "supabase" })], []],
    [[job({ storage_provider: "supabase" })], [file({ store: "supabase" })], []],
    [[job({ storage_provider: "supabase" })], [], []],
    [[job({ storage_provider: "supabase", not_before: future })], [file({ store: "supabase" })], []],
    [[], [file({ store: "supabase" })], [photo()]],
  ]) {
    const inventory = buildMediaInventory(registry({ jobs, photographs }), files, [], {});
    assert.equal(inventory.items[0].status, photographs.length ? "referenced" : "inspect-only");
    assert.equal(inventory.items[0].fingerprint, null);
    assert.match(inventory.items[0].reason, /Legacy Supabase files are inspect-only.*version-conditional removal and verified absence are unavailable/);
  }
});

function loadModule(url, mocks, globals = {}) {
  const source = ts.transpileModule(readFileSync(url, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(source, { exports, require: name => mocks[name] ?? require(name), Error, Date, FormData, ...globals });
  return exports;
}

test("storage reader exhausts sorted Supabase pages/folders and disables all removal on a failed source", async () => {
  const calls = [];
  let denied = false;
  const supabase = {
    rpc: () => Promise.resolve({ data: { version: 1, ...registry() } }),
    storage: { from: () => ({ list: async (folder, options) => {
      calls.push([folder, options.offset]);
      if (denied) return { error: new Error("Private failure") };
      if (!folder) return { data: [{ id: null, metadata: null, name: "uploads" }] };
      return { data: options.offset === 0 ? Array.from({ length: 100 }, (_, i) => ({
        name: `${i}.jpg`, id: `id-${i}`, updated_at: date, metadata: { size: 200, eTag: `v${i}` },
      })) : [] };
    } }) },
  };
  const server = loadModule(new URL("./server.ts", import.meta.url), {
    "server-only": {}, "@/lib/photographs/config": { PHOTOGRAPH_BUCKET: "fixture" },
    "@/lib/r2/server": { listMediaR2Inventory: async () => ({ objects: [file()], scopes }) },
    "./inventory": { buildMediaInventory, parseMediaRegistry },
  });
  const inventory = await server.readMediaInventory(supabase);
  assert.equal(inventory.items.length, 101);
  assert.ok(inventory.items.filter(item => item.store === "supabase").every(item => item.status === "inspect-only" && item.fingerprint === null));
  assert.deepEqual(calls, [["", 0], ["uploads", 0], ["uploads", 100]]);
  denied = true;
  const partial = await server.readMediaInventory(supabase);
  assert.ok(partial.issues.length);
  assert.ok(partial.items.every(item => item.fingerprint === null));
});

function actionHarness({ denied = false, inventory = buildMediaInventory(registry(), [file()]), cleanupThrows = false, env = {} } = {}) {
  const calls = [];
  const config = loadModule(new URL("./config.ts", import.meta.url), { "server-only": {} }, { process: { env } });
  const actions = loadModule(new URL("../../app/(admin)/admin/media/actions.ts", import.meta.url), {
    "next/cache": { revalidatePath: value => calls.push(["revalidate", value]) },
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/cache-invalidation": { invalidatePhotographsAndPalettes: () => calls.push(["invalidate"]) },
    "@/lib/media/config": config,
    "@/lib/media/server": {
      readMediaInventory: async () => { calls.push(["inventory"]); return inventory; },
      cleanupReviewedR2Media: async (...args) => { calls.push(["reviewed-r2", ...args]); if (cleanupThrows) throw Error("Unknown write result"); },
    },
    "@/lib/supabase/admin": { requireAdmin: async () => { calls.push(["auth"]); if (denied) throw Error("Denied"); return { supabase: {} }; } },
    "../actions": { retryStorageCleanupAction: async (...args) => { calls.push(["retry", ...args]); assert.fail("Media must never invoke legacy maintenance cleanup."); } },
  });
  return { ...actions, calls, item: inventory.items[0], env };
}
const enabledActionHarness = options => actionHarness({ ...options, env: { CMS_MEDIA_DELETE_ENABLED: "true" } });
const confirmed = () => { const data = new FormData(); data.set("confirmation", "permanently-remove"); return data; };

test("Media deletion is disabled by default and rejects forged enablement before inventory or cleanup", async () => {
  for (const value of [undefined, "", "false", "TRUE", "1", " true", "true "]) {
    const env = value === undefined ? {} : { CMS_MEDIA_DELETE_ENABLED: value };
    const h = actionHarness({ env });
    const data = confirmed(); data.set("CMS_MEDIA_DELETE_ENABLED", "true"); data.set("deletionEnabled", "true");
    const result = await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, { deletionEnabled: true }, data, true);
    assert.match(result.error, /deletion is disabled.*Inspection is still available.*No removal was attempted/);
    assert.deepEqual(h.calls, [["auth"]], "No inventory/cleanup RPC, storage operation, resolution or invalidation");
  }
  const denied = actionHarness({ denied: true });
  await assert.rejects(denied.removeUnusedMediaAction("x", "y", {}, confirmed()), /Denied/);
  assert.deepEqual(denied.calls, [["auth"]], "Disabled deployments still enforce administrator authorization");
});

test("server rechecks the switch for stale enabled clients", async () => {
  const h = enabledActionHarness();
  h.env.CMS_MEDIA_DELETE_ENABLED = "false";
  assert.match((await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, confirmed())).error, /deletion is disabled/);
  assert.deepEqual(h.calls, [["auth"]]);
});

test("Media action authenticates and requires explicit confirmation before any inventory or mutation", async () => {
  const denied = enabledActionHarness({ denied: true });
  await assert.rejects(denied.removeUnusedMediaAction("x", "y", {}, confirmed()), /Denied/);
  assert.deepEqual(denied.calls, [["auth"]]);
  const h = enabledActionHarness();
  const result = await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, new FormData());
  assert.match(result.error, /explicitly confirm/);
  assert.deepEqual(h.calls, [["auth"]]);
});

test("Media action rechecks complete usage and manifest, refusing stale, referenced or active files", async () => {
  const h = enabledActionHarness();
  assert.match((await h.removeUnusedMediaAction(h.item.id, "f".repeat(64), {}, confirmed())).error, /No removal was attempted/);
  assert.equal(h.calls.some(([name]) => ["retry", "reviewed-r2"].includes(name)), false);
  for (const inventory of [
    buildMediaInventory(registry({ photographs: [photo()] }), [file()]),
    buildMediaInventory(registry({ jobs: [job({ not_before: future })] }), [file()]),
    buildMediaInventory(registry(), [file()], ["Incomplete"]),
  ]) {
    const blocked = enabledActionHarness({ inventory });
    await blocked.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, confirmed());
    assert.equal(blocked.calls.some(([name]) => ["retry", "reviewed-r2"].includes(name)), false);
  }
  const retargeted = enabledActionHarness({ inventory: buildMediaInventory(registry(), [file()], [], { ...scopes, "r2-published": "f".repeat(64) }) });
  await retargeted.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, confirmed());
  assert.equal(retargeted.calls.some(([name]) => ["retry", "reviewed-r2"].includes(name)), false);
});

test("R2 Media passes only the revalidated server item to guarded cleanup, never a client manifest or maintenance fallback", async () => {
  for (const options of [{}, { cleanupThrows: true }]) {
    const h = enabledActionHarness(options);
    const forged = { path: "unreviewed.jpg", files: [], r2Scope: "f".repeat(64) };
    const data = confirmed(); data.set("manifest", JSON.stringify(forged));
    const result = await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, forged, data, forged);
    assert.equal(h.calls.filter(([name]) => name === "reviewed-r2").length, 1);
    assert.equal(h.calls.find(([name]) => name === "reviewed-r2")[2], h.item);
    assert.equal(h.calls.some(([name]) => name === "retry"), false);
    assert.ok(result.message || result.error);
  }
});

test("client manifest cannot bypass Media confirmation, even with valid id/fingerprint", async () => {
  const h = enabledActionHarness();
  assert.equal(h.removeUnusedMediaAction.length, 4, "No new manifest/mode action parameter");
  const data = new FormData(); data.set("manifest", JSON.stringify(h.item));
  assert.match((await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, h.item, data, h.item)).error, /explicitly confirm/);
  assert.deepEqual(h.calls, [["auth"]]);
  const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  assert.match(server, /^import "server-only";/);
  assert.doesNotMatch(server, /["']use server["']/);
});

test("Media rejects legacy Supabase server-side, including forged/stale unused status, fingerprints and provider requests", async () => {
  const legacy = buildMediaInventory(registry({ jobs: [job({ storage_provider: "supabase" })] }), [file({ store: "supabase" })]).items[0];
  const r2 = enabledActionHarness().item;
  for (const item of [
    legacy,
    { ...legacy, status: "unused", fingerprint: "e".repeat(64) },
    { ...r2, store: "supabase" },
    { ...r2, job: job({ storage_provider: "supabase" }) },
  ]) {
    const h = enabledActionHarness({ inventory: { items: [item], issues: [] } });
    const data = confirmed(); data.set("manifest", JSON.stringify(r2)); data.set("provider", "r2");
    const result = await h.removeUnusedMediaAction(item.id, item.fingerprint ?? "e".repeat(64), r2, data, r2);
    assert.match(result.error, /Legacy Supabase files are inspect-only.*No removal was attempted/);
    assert.deepEqual(h.calls, [["auth"], ["inventory"]], "No cleanup RPC, object deletion, resolution or invalidation");
  }
  const source = readFileSync(new URL("../../app/(admin)/admin/media/actions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /retryStorageCleanupAction/, "No callable legacy deletion fallback remains in Media");
});

test("registry migration is admin-only, read-only and does not change cleanup/publication contracts", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261212000000_admin_media_registry.sql", import.meta.url), "utf8").split("-- Preserve the provider-returning")[0];
  assert.match(sql, /if not public\.is_admin\(\)/);
  assert.match(sql, /security definer\s+set search_path = ''/);
  assert.match(sql, /revoke all.*from public, anon/);
  assert.match(sql, /grant execute.*to authenticated/);
  assert.match(sql, /from private\.storage_cleanup_jobs/);
  assert.doesNotMatch(sql, /\b(insert|update|delete|alter table|drop)\b/i);
});

test("final cleanup guard rechecks catalogue identity, delivery sources and related active reservations", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261212000000_admin_media_registry.sql", import.meta.url), "utf8").split("-- Preserve the provider-returning")[1];
  assert.match(sql, /if not public\.is_admin\(\)/);
  assert.match(sql, /returns text/);
  assert.match(sql, /for update/);
  assert.match(sql, /photograph\.id = cleanup_job\.photograph_id/);
  assert.match(sql, /sha256\(convert_to\(cleanup_job\.storage_path, 'UTF8'\)\)/);
  assert.match(sql, /related\.photograph_id = cleanup_job\.photograph_id[\s\S]*related\.not_before >/);
  assert.match(sql, /return cleanup_job\.storage_provider/);
  assert.doesNotMatch(sql, /delete from|drop |alter table/i);
});
