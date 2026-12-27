import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as variants from "../../../lib/r2/variant-keys.ts";

const require = createRequire(import.meta.url);
const id = "00000000-0000-4000-8000-000000000011";
const storagePath = "uploads/fictional.jpg";
const source = ts.transpileModule(readFileSync(new URL("./actions.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function harness({ ready = "r2", readinessError, jobs = [], statusError, statusThrows, denied, queueError, provider = "r2", deleteError, resolveError, expiryError, references = { data: [] } } = {}) {
  const calls = [], logs = [], refreshed = [], scheduled = [];
  const mocks = {
    "next/server": { after: callback => scheduled.push(callback) },
    "next/cache": { revalidatePath: path => refreshed.push(path) },
    "next/navigation": {},
    "@/lib/cache-invalidation": { invalidatePhotographsAndPalettes() {
      if (expiryError) throw expiryError;
      refreshed.push("catalogue");
    } },
    "@/lib/photographs/config": { PHOTOGRAPH_BUCKET: "fixture-bucket" },
    "@/lib/r2/variant-keys": variants,
    "@/lib/r2/server": {
      deletePublishedObject: async path => { calls.push(["delete-r2", path]); if (deleteError) throw deleteError; },
      deleteR2ObjectForCleanup: async path => { calls.push(["retry-r2", path]); if (deleteError) throw deleteError; },
    },
    "@/lib/supabase/server": {},
    "@/lib/supabase/admin": { requireAdmin: async () => {
      calls.push(["auth"]);
      if (denied) throw Error("Denied");
      return { supabase: {
        from(table) {
          assert.equal(table, "photographs");
          return { select: () => ({ like(column, pattern) {
            assert.equal(column, "storage_path");
            assert.equal(pattern, variants.variantPrefix(storagePath).replaceAll("_", "\\_") + "%");
            return { limit: async () => references };
          } }) };
        },
        rpc(name, args) {
          calls.push([name, args]);
          if (name === "queue_photograph_deletion") return { single: async () => ({
            data: { filename: "fictional.jpg", storage_path: storagePath }, error: queueError,
          }) };
          if (name === "begin_storage_cleanup_job") return Promise.resolve({ data: ready, error: readinessError });
          if (name === "list_storage_cleanup_jobs") {
            if (statusThrows) return Promise.reject(Error("Fixture status transport failure"));
            return Promise.resolve({ data: jobs, error: statusError });
          }
          if (name === "resolve_storage_cleanup_job") return Promise.resolve({ error: resolveError });
          if (name === "record_storage_cleanup_job") return Promise.resolve({});
          assert.fail(`Unexpected RPC ${name}`);
        },
        storage: { from(bucket) {
          assert.equal(bucket, "fixture-bucket");
          return { remove: async paths => { calls.push(["delete-supabase", ...paths]); return {}; } };
        } },
      } };
    } },
  };
  const exports = {};
  runInNewContext(source, {
    exports, Error, require: name => mocks[name] ?? require(name),
    process: { env: { NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL: provider === "r2" ? "https://fixture.invalid" : "" } },
    console: {
      error: (...args) => logs.push(["error", ...args]),
      info: (...args) => logs.push(["info", ...args]),
    },
  });
  return { ...exports, calls, logs, refreshed, scheduled };
}

test("deletion validates the identifier and admin session before any mutation", async () => {
  const invalid = harness();
  await assert.rejects(invalid.deletePhotographAction("invalid"), /Invalid photograph/);
  assert.deepEqual(invalid.calls, []);
  const denied = harness({ denied: true });
  await assert.rejects(denied.deletePhotographAction(id), /Denied/);
  assert.deepEqual(denied.calls.map(([name]) => name), ["auth"]);
});

test("direct preview references and lookup failures keep both withdrawal and retry pending", async () => {
  for (const references of [{ data: [{ id }] }, { error: { code: "denied" } }, { data: null }]) {
    const h = harness({ references });
    assert.match((await h.deletePhotographAction(id)).message, /pending/);
    assert.ok((await h.retryStorageCleanupAction(storagePath, {})).error);
    assert.ok(!h.calls.some(([name]) => ["delete-r2", "retry-r2", "resolve_storage_cleanup_job"].includes(name)));
  }
});

test("expiry failure preserves a committed withdrawal and its cleanup status", async () => {
  for (const ready of ["r2", null]) {
    const h = harness({ ready, expiryError: Error("Cache unavailable") });
    const result = await h.deletePhotographAction(id);
    assert.match(result.message, /removed from the archive/);
    assert.equal(result.message.includes("pending"), ready === null);
    assert.deepEqual(h.refreshed, []);
    assert.equal(h.scheduled.length, 1);
    assert.throws(h.scheduled[0], /Cache unavailable/);
  }
});

test("a failed deletion reservation never attempts cleanup", async () => {
  const h = harness({ queueError: { code: "fixture" } });
  await assert.rejects(h.deletePhotographAction(id), /could not be deleted/);
  assert.deepEqual(h.calls.map(([name]) => name), ["auth", "queue_photograph_deletion"]);
});

for (const [label, options, reason] of [
  ["upload waiting period", { ready: null, jobs: [{ storage_path: storagePath, cleanup_ready: false, not_before: "2026-12-12T12:00:00Z" }] }, "waiting_period"],
  ["missing or protected reservation", { ready: null }, "reservation_unavailable"],
  ["legacy boolean RPC contract", { ready: true }, "provider_contract_mismatch"],
  ["provider mismatch", { ready: "supabase" }, "provider_contract_mismatch"],
  ["unrecognized provider payload", { ready: "uploads/private-diagnostic.jpg" }, "provider_contract_mismatch"],
  ["readiness RPC error", { ready: null, readinessError: { code: "PGRST202", message: "Fixture missing RPC" } }, "readiness_rpc_error"],
  ["untrusted error code", { ready: null, readinessError: { code: "raw error with private/path", message: "Fixture missing RPC" } }, "readiness_rpc_error"],
  ["diagnostic RPC error", { ready: null, statusError: { code: "fixture" } }, "reservation_unavailable"],
  ["diagnostic transport exception", { ready: null, statusThrows: true }, "reservation_unavailable"],
]) {
  test(`${label} stays pending, reports why and never deletes or blindly retries`, async () => {
    const h = harness(options);
    const result = await h.deletePhotographAction(id);
    assert.match(result.message, /removed from the archive.*pending.*File maintenance/);
    assert.match(result.message, /No file removal was attempted.*refresh the status before retrying/);
    assert.deepEqual(h.calls.map(([name]) => name), [
      "auth", "queue_photograph_deletion", "begin_storage_cleanup_job", "list_storage_cleanup_jobs",
    ]);
    assert.deepEqual(h.refreshed, []);
    h.scheduled[0]();
    assert.deepEqual(h.refreshed, ["catalogue", "/admin/photos", "/admin/photos/[id]/edit"]);
    const expectedEvent = options.readinessError ? "admin_storage_cleanup_check_failed"
      : options.ready !== null ? "admin_storage_cleanup_provider_mismatch"
      : "admin_storage_cleanup_pending";
    assert.equal(h.logs[0][0], options.readinessError || options.ready !== null ? "error" : "info");
    assert.equal(h.logs[0][1], expectedEvent);
    const details = h.logs[0][2];
    assert.equal(details.reason, reason);
    assert.equal(details.expectedProvider, "r2");
    if (options.jobs) assert.equal(details.notBefore, options.jobs[0].not_before);
    if (options.readinessError) assert.equal(details.code,
      /^[a-z0-9_]{1,40}$/i.test(options.readinessError.code) ? options.readinessError.code : undefined);
    if (options.statusError) assert.equal(details.statusCode, options.statusError.code);
    if (options.statusThrows) assert.equal(details.statusCode, "status_unavailable");
    assert.doesNotMatch(JSON.stringify(h.logs), /uploads\/|private\/path|Fixture missing RPC|Fixture status transport failure/);
  });
}

for (const provider of ["r2", "supabase"]) {
  test(`verified ${provider} readiness removes only that provider and resolves its reservation`, async () => {
    const h = harness({ provider, ready: provider });
    assert.match((await h.deletePhotographAction(id)).message, /removed from the archive\.$/);
    assert.deepEqual(h.calls.map(([name]) => name), [
      "auth", "queue_photograph_deletion", "begin_storage_cleanup_job", `delete-${provider}`, "resolve_storage_cleanup_job",
    ]);
    assert.equal(h.calls[3][1], storagePath);
    assert.deepEqual(h.logs, []);
  });
}

test("manual cleanup also fails closed on a null or legacy readiness response", async () => {
  for (const ready of [null, true]) {
    const h = harness({ ready });
    assert.match((await h.retryStorageCleanupAction(storagePath, {})).error, /isn't ready/);
    assert.deepEqual(h.calls.map(([name]) => name), ["auth", "begin_storage_cleanup_job"]);
  }
});

test("established maintenance keeps its two-argument action and uses only the verified RPC provider", async () => {
  for (const ready of ["r2", "supabase"]) {
    const h = harness({ ready, provider: ready === "r2" ? "supabase" : "r2" });
    assert.equal(h.retryStorageCleanupAction.length, 2);
    assert.match((await h.retryStorageCleanupAction(storagePath, {})).message, /Unused file removed/);
    assert.deepEqual(h.calls.map(([name]) => name), [
      "auth", "begin_storage_cleanup_job", ready === "r2" ? "retry-r2" : "delete-supabase", "resolve_storage_cleanup_job",
    ]);
  }
  const denied = harness({ denied: true });
  await assert.rejects(denied.retryStorageCleanupAction(storagePath, {}), /Denied/);
  assert.deepEqual(denied.calls, [["auth"]]);
});

test("cleanup failure and resolution logs retain safe codes without raw paths or error text", async () => {
  const privateError = Object.assign(new Error("Private R2 detail: uploads/fictional.jpg"), { code: "AccessDenied" });
  const failed = harness({ deleteError: privateError });
  assert.match((await failed.deletePhotographAction(id)).message, /pending/);
  assert.equal(failed.logs[0][1], "admin_storage_cleanup_failed");
  assert.equal(failed.logs[0][2].code, "AccessDenied");
  const unresolved = harness({ resolveError: { code: "PGRST202", message: privateError.message } });
  await unresolved.deletePhotographAction(id);
  assert.equal(unresolved.logs[0][1], "admin_storage_cleanup_resolution_failed");
  const retryFailed = harness({ deleteError: privateError });
  await retryFailed.retryStorageCleanupAction(storagePath, {});
  assert.equal(retryFailed.logs[0][1], "admin_storage_cleanup_retry_failed");
  const retryCheckFailed = harness({ readinessError: { code: "PGRST202", message: privateError.message } });
  await retryCheckFailed.retryStorageCleanupAction(storagePath, {});
  for (const h of [failed, unresolved, retryFailed, retryCheckFailed]) {
    assert.doesNotMatch(JSON.stringify(h.logs), /Private R2 detail|uploads\/|fictional\.jpg/);
  }
});
