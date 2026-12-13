"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { readMediaInventory } from "@/lib/media/server";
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
    // Reuse the database reservation and provider-aware derivative cleanup.
    const result = await retryStorageCleanupAction(item.path, {}, item.job.storage_provider);
    revalidatePath("/admin/media");
    revalidatePath("/admin/photos/tools");
    return result;
  } catch (error) {
    unstable_rethrow(error);
    revalidatePath("/admin/media");
    return { error: "Removal could not be confirmed. Refresh Media and inspect the tracked cleanup before retrying." };
  }
}
