import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { PHOTOGRAPH_BUCKET } from "@/lib/photographs/config";
import { listMediaR2Objects } from "@/lib/r2/server";
import { buildMediaInventory, parseMediaRegistry, type MediaObject } from "./inventory";

async function listSupabaseObjects(supabase: SupabaseClient): Promise<MediaObject[]> {
  const objects: MediaObject[] = [], folders = [""], visited = new Set<string>();
  // Bound work; hitting a limit is an incomplete inventory, never deletion permission.
  while (folders.length) {
    const folder = folders.shift()!;
    if (visited.has(folder) || visited.size >= 256) throw Error("Incomplete storage listing.");
    visited.add(folder);
    for (let offset = 0; ; offset += 100) {
      if (offset >= 10_000 || objects.length >= 10_000) throw Error("Storage listing limit reached.");
      const { data, error } = await supabase.storage.from(PHOTOGRAPH_BUCKET).list(folder, {
        limit: 100, offset, sortBy: { column: "name", order: "asc" },
      });
      if (error || !Array.isArray(data)) throw Error("Storage listing unavailable.");
      for (const file of data) {
        const path = folder ? `${folder}/${file.name}` : file.name;
        if (!file.id && file.metadata === null) folders.push(path);
        else objects.push({
          store: "supabase", path, bytes: typeof file.metadata?.size === "number" ? file.metadata.size : NaN, modified: file.updated_at ?? "",
          version: String(file.metadata?.eTag ?? file.metadata?.etag ?? file.id ?? ""),
        });
      }
      if (data.length < 100) break;
    }
  }
  return objects;
}

export async function readMediaInventory(supabase: SupabaseClient) {
  const [registry, r2, legacy] = await Promise.allSettled([
    supabase.rpc("admin_media_registry").then(({ data, error }) => {
      if (error) throw Error("Media registry unavailable.");
      return parseMediaRegistry(data);
    }),
    listMediaR2Objects(),
    listSupabaseObjects(supabase),
  ]);
  const issues: string[] = [];
  if (registry.status === "rejected") issues.push("Usage and ownership could not be verified. The admin media registry migration may not be applied.");
  if (r2.status === "rejected") issues.push("R2 file inventory is unavailable or incomplete.");
  if (legacy.status === "rejected") issues.push("Legacy Supabase file inventory is unavailable or incomplete.");
  return buildMediaInventory(
    registry.status === "fulfilled" ? registry.value : { photographs: [], jobs: [] },
    [...(r2.status === "fulfilled" ? r2.value : []), ...(legacy.status === "fulfilled" ? legacy.value : [])],
    issues,
  );
}
