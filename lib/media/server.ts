import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { PHOTOGRAPH_BUCKET } from "@/lib/photographs/config";
import { deleteReviewedR2Media, listMediaR2Inventory } from "@/lib/r2/server";
import { buildMediaInventory, parseMediaRegistry, type MediaItem, type MediaObject } from "./inventory";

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
    listMediaR2Inventory(),
    listSupabaseObjects(supabase),
  ]);
  const issues: string[] = [];
  if (registry.status === "rejected") issues.push("Usage and ownership could not be verified. The admin media registry migration may not be applied.");
  if (r2.status === "rejected") issues.push("R2 file inventory is unavailable or incomplete.");
  if (legacy.status === "rejected") issues.push("Legacy Supabase file inventory is unavailable or incomplete.");
  return buildMediaInventory(
    registry.status === "fulfilled" ? registry.value : { photographs: [], jobs: [] },
    [...(r2.status === "fulfilled" ? r2.value.objects : []), ...(legacy.status === "fulfilled" ? legacy.value : [])],
    issues,
    r2.status === "fulfilled" ? r2.value.scopes : {},
  );
}

// Internal server-only orchestration, not a callable Server Action accepting
// client manifests. The action must first authenticate/confirm/revalidate.
export async function cleanupReviewedR2Media(supabase: SupabaseClient, item: MediaItem) {
  if (item.status !== "unused" || item.job?.storage_provider !== "r2" || !item.r2Scope) {
    throw Error("Media cleanup could not be verified.");
  }
  const { data, error } = await supabase.rpc("begin_storage_cleanup_job", { job_storage_path: item.path });
  if (error || data !== "r2") throw Error("Media cleanup reservation or provider changed.");
  await deleteReviewedR2Media(item); // Includes conditional deletes and verified absence.
  const resolved = await supabase.rpc("resolve_storage_cleanup_job", { job_storage_path: item.path });
  if (resolved.error) throw Error("Media cleanup resolution could not be confirmed.");
}
