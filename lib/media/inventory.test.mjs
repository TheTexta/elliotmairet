import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { buildMediaInventory, mediaDerivativePath, parseMediaRegistry, safeMediaPath } from "./inventory.ts";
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
  const legacy = buildMediaInventory(registry({ jobs: [job({ storage_provider: "supabase", storage_path: "legacy.jpg" })] }), [file({ store: "supabase", path: "legacy.jpg" })]);
  assert.equal(legacy.items[0].status, "unused");
});

function loadModule(url, mocks) {
  const source = ts.transpileModule(readFileSync(url, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(source, { exports, require: name => mocks[name] ?? require(name), Error, Date, FormData });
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
    "@/lib/r2/server": { listMediaR2Objects: async () => [file()] },
    "./inventory": { buildMediaInventory, parseMediaRegistry },
  });
  const inventory = await server.readMediaInventory(supabase);
  assert.equal(inventory.items.length, 101);
  assert.deepEqual(calls, [["", 0], ["uploads", 0], ["uploads", 100]]);
  denied = true;
  const partial = await server.readMediaInventory(supabase);
  assert.ok(partial.issues.length);
  assert.ok(partial.items.every(item => item.fingerprint === null));
});

function actionHarness({ denied = false, inventory = buildMediaInventory(registry(), [file()]), retryResult = { message: "Unused file removed." }, retryThrows = false } = {}) {
  const calls = [];
  const actions = loadModule(new URL("../../app/(admin)/admin/media/actions.ts", import.meta.url), {
    "next/cache": { revalidatePath: value => calls.push(["revalidate", value]) },
    "next/navigation": { unstable_rethrow: () => {} },
    "@/lib/media/server": { readMediaInventory: async () => { calls.push(["inventory"]); return inventory; } },
    "@/lib/supabase/admin": { requireAdmin: async () => { calls.push(["auth"]); if (denied) throw Error("Denied"); return { supabase: {} }; } },
    "../actions": { retryStorageCleanupAction: async (...args) => { calls.push(["retry", ...args]); if (retryThrows) throw Error("Unknown write result"); return retryResult; } },
  });
  return { ...actions, calls, item: inventory.items[0] };
}
const confirmed = () => { const data = new FormData(); data.set("confirmation", "permanently-remove"); return data; };

test("Media action authenticates and requires explicit confirmation before any inventory or mutation", async () => {
  const denied = actionHarness({ denied: true });
  await assert.rejects(denied.removeUnusedMediaAction("x", "y", {}, confirmed()), /Denied/);
  assert.deepEqual(denied.calls, [["auth"]]);
  const h = actionHarness();
  const result = await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, new FormData());
  assert.match(result.error, /explicitly confirm/);
  assert.deepEqual(h.calls, [["auth"]]);
});

test("Media action rechecks complete usage and manifest, refusing stale, referenced or active files", async () => {
  const h = actionHarness();
  assert.match((await h.removeUnusedMediaAction(h.item.id, "f".repeat(64), {}, confirmed())).error, /No removal was attempted/);
  assert.equal(h.calls.some(([name]) => name === "retry"), false);
  for (const inventory of [
    buildMediaInventory(registry({ photographs: [photo()] }), [file()]),
    buildMediaInventory(registry({ jobs: [job({ not_before: future })] }), [file()]),
    buildMediaInventory(registry(), [file()], ["Incomplete"]),
  ]) {
    const blocked = actionHarness({ inventory });
    await blocked.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, confirmed());
    assert.equal(blocked.calls.some(([name]) => name === "retry"), false);
  }
});

test("confirmed unused Media delegates only its server-owned path/provider to existing cleanup, no automatic retry", async () => {
  for (const options of [{}, { retryThrows: true }, { retryResult: { error: "Partial derivative removal; cleanup retained." } }]) {
    const h = actionHarness(options);
    const result = await h.removeUnusedMediaAction(h.item.id, h.item.fingerprint, {}, confirmed());
    assert.equal(h.calls.filter(([name]) => name === "retry").length, 1);
    assert.equal(h.calls.find(([name]) => name === "retry")[1], path);
    assert.equal(h.calls.find(([name]) => name === "retry")[3], "r2");
    assert.ok(result.message || result.error);
  }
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
