"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { invalidatePhotographsAndPalettes } from "@/lib/cache-invalidation";
import { cleanupReviewedR2Media, readMediaInventory } from "@/lib/media/server";
import { requireAdmin } from "@/lib/supabase/admin";
import { retryStorageCleanupAction, type AdminActionState } from "../actions";

export async function removeUnusedMediaAction(
  id: string,
  fingerprint: string,
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const { supabase } = await requireAdmin();
  if (typeof id !== "string" || typeof fingerprint !== "string" || !(formData instanceof FormData)
    || !/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(fingerprint)
    || formData.get("confirmation") !== "permanently-remove") {
    return { error: "Review the file and explicitly confirm permanent removal." };
  }
  // No client-supplied path, provider, usage or file manifest is trusted.
  const inventory = await readMediaInventory(supabase);
  const item = inventory.items.find(item => item.id === id);
  if (inventory.issues.length || !item || item.status !== "unused" || !item.job || item.fingerprint !== fingerprint) {
    return { error: "File ownership, usage or contents changed or could not be verified. Refresh Media and inspect it again. No removal was attempted." };
  }
  try {
    let result: AdminActionState;
    if (item.job.storage_provider === "r2") {
      // No manifest/mode argument is exposed on either callable action.
      await cleanupReviewedR2Media(supabase, item);
      invalidatePhotographsAndPalettes();
      revalidatePath("/admin/photos");
      result = { message: "Unused file removed." };
    } else {
      // Preserve the authenticated Supabase/RLS cleanup path and provider pin.
      result = await retryStorageCleanupAction(item.path, {}, "supabase");
    }
    revalidatePath("/admin/media");
    revalidatePath("/admin/photos/tools");
    return result;
  } catch (error) {
    unstable_rethrow(error);
    revalidatePath("/admin/media");
    return { error: "Removal could not be confirmed. Refresh Media and inspect the tracked cleanup before retrying." };
  }
}
