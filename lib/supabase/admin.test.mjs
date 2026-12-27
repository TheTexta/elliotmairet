import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cache } from "react";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("./admin.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture({ mode, user = { id: "fictional-user" }, authenticationError = null, legacy = true, shared = true, legacyError = null, sharedError = null } = {}) {
  const calls = [], warnings = [];
  const supabase = {
    auth: { async getUser() { calls.push("verified-user"); return { data: { user }, error: authenticationError }; } },
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === "is_admin") return { data: legacy, error: legacyError };
      assert.equal(name, "cms_has_access");
      assert.equal(args.p_project, "elliot");
      return { data: shared, error: sharedError };
    },
  };
  const exports = {};
  const accessSource = ts.transpileModule(readFileSync(new URL("../shared-cms/access.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const access = {};
  runInNewContext(accessSource, { exports: access, console: { warn: (...args) => warnings.push(args) } });
  runInNewContext(source, {
    exports, process: { env: { CMS_ACCESS_MODE: mode } }, Error,
    require(name) {
      if (name === "react") return { cache };
      if (name === "./server") return { createClient: async () => supabase };
      if (name === "@/lib/shared-cms/access") return access;
      if (name === "next/navigation") return { redirect: () => { throw new Error("login redirect"); } };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  return { ...exports, calls, warnings };
}

test("anonymous sessions never compare membership or call privileged RPCs", async () => {
  const h = fixture({ mode: "shadow", user: null });
  assert.equal(await h.getAdminSession(), null);
  assert.deepEqual(h.calls, ["verified-user"]);
});

test("an Auth error never becomes a verified-user comparison", async () => {
  const h = fixture({ mode: "shadow", authenticationError: { message: "private verification error" } });
  assert.equal(await h.getAdminSession(), null);
  assert.deepEqual(h.calls, ["verified-user"]);
});

for (const mode of [undefined, "legacy"]) test(`mode ${mode ?? "unset"} preserves legacy without a shared lookup`, async () => {
  const h = fixture({ mode });
  assert.ok(await h.getAdminSession());
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1][0], "is_admin");
});

for (const [legacy, shared] of [[true, false], [false, true], [true, true], [false, false]]) {
  test(`shadow never changes legacy=${legacy} when shared=${shared}`, async () => {
    const h = fixture({ mode: "shadow", legacy, shared });
    assert.equal(Boolean(await h.getAdminSession()), legacy);
    assert.deepEqual(h.calls.map(call => typeof call === "string" ? call : call[0]), ["verified-user", "is_admin", "cms_has_access"]);
    assert.equal(h.warnings.length, Number(legacy !== shared));
    if (h.warnings.length) assert.deepEqual(Array.from(h.warnings[0]), ["CMS membership", "elliot", "mismatch"]);
  });
}

test("missing shared RPC leaves shadow authoritative and logs no user or raw error", async () => {
  const h = fixture({ mode: "shadow", sharedError: { message: "do not log private error" } });
  assert.ok(await h.getAdminSession());
  assert.deepEqual(Array.from(h.warnings[0]), ["CMS membership", "elliot", "unavailable"]);
});

test("legacy verification failure denies before comparison", async () => {
  const h = fixture({ mode: "shadow", legacyError: {} });
  await assert.rejects(h.getAdminSession(), /Unable to verify/);
  assert.equal(h.calls.length, 2);
});

for (const mode of ["shared", "invalid"]) test(`${mode} cannot enable an unreviewed Elliot RLS cutover`, async () => {
  const h = fixture({ mode });
  await assert.rejects(h.requireAdmin(), /cutover is not enabled/);
  assert.equal(h.calls.length, 2);
});
