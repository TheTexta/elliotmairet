import { isDeepStrictEqual } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { decodeCatalogue, decodePalette, snapshotChanged } from "../lib/photographs/catalogue-snapshot.ts";

function publicKey() {
  const key = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim();
  if (key?.startsWith("sb_publishable_")) return key;
  if (key?.split(".").length === 3) {
    const payload = Buffer.from(key.split(".")[1], "base64url").toString();
    if (JSON.parse(payload).role === "anon") return key;
  }
  throw new Error("Expected a publishable or anonymous key.");
}

function catalogueClient() {
  const url = URL.parse(process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!url) throw new Error("Set NEXT_PUBLIC_SUPABASE_URL to the primary gateway.");
  const local = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((!local && url.origin !== "https://api.dextery.dev") ||
      url.pathname !== "/" || url.username || url.password || url.search || url.hash) {
    throw new Error("Unexpected catalogue origin.");
  }
  return createClient(url.origin, publicKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, {
      ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000),
    }) },
  });
}

async function checkCatalogue() {
  const client = catalogueClient();
  async function read(name, args) {
    const { data, error } = await client.rpc(name, args);
    if (error) throw new Error(`${name} unavailable. Check migrations, public grants and gateway access.`);
    return data;
  }

  const revision = await read("photograph_catalogue_revision");
  if (typeof revision !== "string" || !/^(0|[1-9]\d{0,18})$/.test(revision)) {
    throw new Error("Invalid catalogue revision.");
  }
  const mismatch = await read("photograph_catalogue_snapshot_at", {
    include_palettes: false, expected_revision: revision === "0" ? "1" : "0",
  });
  if (mismatch?.changed !== true) throw new Error("The guarded snapshot accepted a different revision.");
  let plainIds;
  for (const include_palettes of [false, true]) {
    const direct = await read("photograph_catalogue_snapshot", { include_palettes });
    const guarded = await read("photograph_catalogue_snapshot_at", { include_palettes, expected_revision: revision });
    if (snapshotChanged(direct) || snapshotChanged(guarded)) {
      throw new Error("Catalogue changed during the check. Rerun before release.");
    }
    if (!Array.isArray(direct) || !isDeepStrictEqual(direct, guarded)) {
      throw new Error("Direct and revision-checked snapshots disagree.");
    }
    const rows = decodeCatalogue(direct, include_palettes);
    const ids = rows.map(row => row.id);
    if (!include_palettes) {
      plainIds = ids;
      continue;
    }
    if (!isDeepStrictEqual(plainIds, ids)) {
      throw new Error("Plain and palette snapshots have different photographs or ordering.");
    }
    const sample = rows.find(row => row.palette.length) ?? rows[0];
    const id = sample?.id ?? "00000000-0000-0000-0000-000000000000";
    const detail = await read("photograph_palette_snapshot", { p_photograph_id: id });
    if (snapshotChanged(detail) || !isDeepStrictEqual(decodePalette(detail, id), sample?.palette ?? [])) {
      throw new Error("Detail and catalogue palettes disagree. Check for concurrent writes and rerun.");
    }
  }
  console.log("Public catalogue RPCs passed for plain and palette snapshots.");
}

try {
  await checkCatalogue();
} catch (error) {
  console.error(error instanceof TypeError || error instanceof SyntaxError
    ? "Check NEXT_PUBLIC_SUPABASE_URL and the public Supabase key."
    : error.message);
  process.exitCode = 1;
}
