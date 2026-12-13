"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { invalidatePhotographsAndPalettes } from "@/lib/cache-invalidation";
import { isMediaDeletionEnabled } from "@/lib/media/config";
import { cleanupReviewedR2Media, readMediaInventory } from "@/lib/media/server";
import { requireAdmin } from "@/lib/supabase/admin";
import type { AdminActionState } from "../actions";

export async function removeUnusedMediaAction(
  id: string,
  fingerprint: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const { supabase } = await requireAdmin();
  if (!isMediaDeletionEnabled()) {
    return { error: "Permanent Media file deletion is disabled for this deployment. Inspection is still available. No removal was attempted." };
  }
  if (typeof id !== "string" || typeof fingerprint !== "string" || !(formData instanceof FormData)
    || !/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(fingerprint)
    || formData.get("confirmation") !== "permanently-remove") {
    return { error: "Review the file and explicitly confirm permanent removal." };
  }
  // No client-supplied path, provider, usage or file manifest is trusted.
  const inventory = await readMediaInventory(supabase);
  const item = inventory.items.find(item => item.id === id);
  // Enforce policy independently of UI status/fingerprints, including old clients.
  if (item && (item.store === "supabase" || item.job?.storage_provider === "supabase")) {
    return { error: "Legacy Supabase files are inspect-only in Media because version-conditional removal and verified absence are unavailable. No removal was attempted." };
  }
  if (inventory.issues.length || !item || item.status !== "unused" || !item.job || item.job.storage_provider !== "r2" || item.fingerprint !== fingerprint) {
    return { error: "File ownership, usage or contents changed or could not be verified. Refresh Media and inspect it again. No removal was attempted." };
  }
  try {
    // No manifest/mode argument or legacy maintenance fallback is exposed.
    await cleanupReviewedR2Media(supabase, item);
    invalidatePhotographsAndPalettes();
    revalidatePath("/admin/photos");
    revalidatePath("/admin/media");
    revalidatePath("/admin/photos/tools");
    return { message: "Unused file removed." };
  } catch (error) {
    unstable_rethrow(error);
    revalidatePath("/admin/media");
    return { error: "Removal could not be confirmed. Refresh Media and inspect the tracked cleanup before retrying." };
  }
}
