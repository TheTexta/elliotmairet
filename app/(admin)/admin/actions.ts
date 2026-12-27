"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import {
  invalidatePhotographs,
  invalidatePhotographsAndPalettes,
  invalidateSiteContent,
} from "@/lib/cache-invalidation";
import { PHOTOGRAPH_BUCKET } from "@/lib/photographs/config";
import { isPhotographJpeg, variantPrefix } from "@/lib/r2/variant-keys";
import {
  deletePublishedObject,
  deleteR2ObjectForCleanup,
} from "@/lib/r2/server";
import { getAdminSession, requireAdmin } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The cleanup RPC protects original and resize-source references. Also protect
// any legacy or unexpected catalogue reference directly into the v1 namespace.
async function checkPreviewReferences(supabase: Awaited<ReturnType<typeof requireAdmin>>["supabase"], path: string) {
  if (!isPhotographJpeg(path)) return;
  const prefix = variantPrefix(path).replaceAll("_", "\\_");
  const { data, error } = await supabase.from("photographs").select("id").like("storage_path", `${prefix}%`).limit(1);
  if (error || !Array.isArray(data) || data.length) throw Error("Preview ownership could not be verified.");
}

function cleanupErrorCode(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^[a-z0-9_]{1,40}$/i.test(code) ? code : undefined;
}

export type AdminActionState = {
  error?: string;
  message?: string;
};

function optionalText(formData: FormData, name: string, maximumLength: number) {
  const value = formData.get(name);

  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();

  if (trimmed.length > maximumLength) {
    throw new Error(`${name} is too long.`);
  }

  return trimmed || null;
}

function optionalDate(formData: FormData, fallback?: string | null) {
  const value = optionalText(formData, "capturedAt", 10) ?? fallback ?? null;

  if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Captured date must use YYYY-MM-DD.");
  }

  return value;
}

function optionalSortOrder(formData: FormData) {
  const value = optionalText(formData, "sortOrder", 12);

  if (value === null) {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed)) {
    throw new Error("Sort order must be a whole number.");
  }

  return parsed;
}

export async function loginAction(
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const email = optionalText(formData, "email", 320);
  const password = formData.get("password");

  if (!email || typeof password !== "string" || !password) {
    return { error: "Enter your email and password." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    return { error: "The email or password is incorrect." };
  }

  let authorized = false;
  try { authorized = Boolean(await getAdminSession()); }
  catch { /* Verification failure never grants access. */ }
  if (!authorized) {
    await supabase.auth.signOut();
    return { error: "This account does not have administrator access." };
  }

  redirect("/admin/photos");
}

export async function signOutAction() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/admin/login");
}

export async function updateSiteContentAction(
  _previousState: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const value = formData.get("footerText");

  if (typeof value !== "string") {
    return { error: "Footer text is required." };
  }

  const footerText = value.replace(/\r\n?/g, "\n");

  if (footerText.length > 2000) {
    return { error: "Footer text must be 2,000 characters or fewer." };
  }

  let seoTitle: string | null;

  try {
    seoTitle = optionalText(formData, "seoTitle", 120);
  } catch {
    return { error: "The site title is too long." };
  }

  const { supabase } = await requireAdmin();
  const { data, error } = await supabase
    .from("site_content")
    .update({
      footer_text: footerText,
      seo_title: seoTitle,
      updated_at: new Date().toISOString(),
    })
    .eq("singleton", true)
    .select("singleton")
    .maybeSingle();

  if (error || !data) {
    return { error: "Site content could not be updated. Your changes have not been saved." };
  }

  invalidateSiteContent();
  return { message: "Site content updated." };
}

export async function updatePhotographAction(id: string, formData: FormData) {
  if (!uuidPattern.test(id)) {
    throw new Error("Invalid photograph identifier.");
  }

  const { supabase } = await requireAdmin();
  // Old action references must not bypass optimistic revisions after rollout.
  // The pre-migration editor still works; database triggers cover old deployed
  // clients during the migration/deployment interval.
  const textState = await supabase.rpc("photograph_text_states");
  if (!textState.error) {
    throw new Error("Text editing has been upgraded. Reload the photograph before saving.");
  }
  if (!["PGRST202", "42883"].includes(textState.error.code)) {
    throw new Error("Text editing could not be verified. Try again.");
  }
  const { error } = await supabase
    .from("photographs")
    .update({
      captured_at: optionalDate(formData),
      title: optionalText(formData, "title", 200),
      alt_text: optionalText(formData, "altText", 500),
      sort_order: optionalSortOrder(formData),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select("filename")
    .single();

  if (error) {
    throw new Error("The photograph could not be updated.");
  }

  invalidatePhotographs();
}

function refreshAfterWithdrawal(photographId: string) {
  // Next flushes queued expirations after the action returns. A failed flush
  // must not replace the success redirect for an already committed withdrawal.
  try {
    after(() => {
      invalidatePhotographsAndPalettes();
      revalidatePath("/admin/photos");
      revalidatePath("/admin/photos/[id]/edit", "page");
    });
  } catch {
    console.error("photograph_cache_expiry_failed", { photographId });
  }
}

export async function deletePhotographAction(id: string): Promise<AdminActionState> {
  if (!uuidPattern.test(id)) {
    throw new Error("Invalid photograph identifier.");
  }

  const { supabase } = await requireAdmin();
  const storageProvider = process.env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL?.trim()
    ? "r2"
    : "supabase";
  const { data, error } = await supabase
    .rpc("queue_photograph_deletion", {
      p_photograph_id: id,
      p_storage_provider: storageProvider,
    })
    .single();

  if (error) {
    throw new Error("The photograph could not be deleted.");
  }

  const deletedPhotograph = data as { filename: string; storage_path: string };
  const { data: cleanupReady, error: readinessError } = await supabase.rpc(
    "begin_storage_cleanup_job",
    { job_storage_path: deletedPhotograph.storage_path },
  );

  if (readinessError || cleanupReady !== storageProvider) {
    // Diagnose using the existing admin-only read RPC, never by bypassing the
    // reservation or attempting removal with an unverified provider.
    let pendingJob: { cleanup_ready: boolean; not_before: string } | undefined;
    let statusCode: string | undefined;
    try {
      const { data: jobs, error: statusError } = await supabase.rpc("list_storage_cleanup_jobs");
      pendingJob = Array.isArray(jobs)
        ? jobs.find(job => job.storage_path === deletedPhotograph.storage_path)
        : undefined;
      statusCode = cleanupErrorCode(statusError);
    } catch {
      statusCode = "status_unavailable";
    }
    const reason = readinessError ? "readiness_rpc_error"
      : cleanupReady !== null ? "provider_contract_mismatch"
      : pendingJob?.cleanup_ready === false ? "waiting_period"
      : "reservation_unavailable";
    const diagnostic = {
      photographId: id,
      reason,
      expectedProvider: storageProvider,
      returnedProvider: cleanupReady === "r2" || cleanupReady === "supabase" ? cleanupReady : null,
      returnedType: cleanupReady === null ? "null" : typeof cleanupReady,
      code: cleanupErrorCode(readinessError),
      statusCode,
      notBefore: pendingJob?.not_before,
    };
    if (readinessError) {
      console.error("admin_storage_cleanup_check_failed", diagnostic);
    } else if (cleanupReady !== null) {
      console.error("admin_storage_cleanup_provider_mismatch", diagnostic);
    } else {
      // Null is the RPC's normal deferred/protected result, not a failed delete.
      console.info("admin_storage_cleanup_pending", diagnostic);
    }
    refreshAfterWithdrawal(id);
    const explanation = reason === "waiting_period"
      ? "The upload safety window has not elapsed."
      : "Readiness or the storage provider could not be verified.";
    return { message: `Photograph removed from the archive. File removal is pending in Photo tools → File maintenance. ${explanation} No file removal was attempted; refresh the status before retrying.` };
  }

  let cleanupError: Error | null = null;

  try {
    if (storageProvider === "r2") {
      await checkPreviewReferences(supabase, deletedPhotograph.storage_path);
      await deletePublishedObject(deletedPhotograph.storage_path);
    } else {
      const { error } = await supabase.storage
        .from(PHOTOGRAPH_BUCKET)
        .remove([deletedPhotograph.storage_path]);

      if (error) throw error;
    }
  } catch (error) {
    cleanupError = error instanceof Error ? error : new Error("Unknown R2 cleanup error.");
  }

  if (cleanupError) {
    const { error: logError } = await supabase.rpc("record_storage_cleanup_job", {
      job_photograph_id: id,
      job_storage_path: deletedPhotograph.storage_path,
      job_operation: "cleanup",
      job_error_message: cleanupError.message,
      job_not_before: new Date().toISOString(),
      job_storage_provider: storageProvider,
    });

    console.error("admin_storage_cleanup_failed", {
      photographId: id,
      code: cleanupErrorCode(cleanupError),
      persisted: !logError,
    });
  } else {
    const { error: resolveError } = await supabase.rpc("resolve_storage_cleanup_job", {
      job_storage_path: deletedPhotograph.storage_path,
    });

    if (resolveError) {
      console.error("admin_storage_cleanup_resolution_failed", {
        photographId: id,
        code: cleanupErrorCode(resolveError),
      });
    }
  }

  refreshAfterWithdrawal(id);
  return { message: cleanupError ? "Photograph removed from the archive. File removal is pending in Advanced tools." : "Photograph removed from the archive." };
}

export async function retryStorageCleanupAction(
  storagePath: string,
  // Preserve the previous-state argument used by maintenance forms.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _previousState: AdminActionState,
): Promise<AdminActionState> {
  if (typeof storagePath !== "string") {
    return { error: "This file could not be identified. Refresh the page and try again." };
  }

  const { supabase } = await requireAdmin();
  const { data: cleanupProvider, error: readinessError } = await supabase.rpc(
    "begin_storage_cleanup_job",
    { job_storage_path: storagePath },
  );

  if (readinessError) {
    console.error("admin_storage_cleanup_check_failed", {
      code: cleanupErrorCode(readinessError),
    });
    return { error: "We couldn't check this file. Please try again." };
  }

  if (cleanupProvider !== "r2" && cleanupProvider !== "supabase") {
    return { error: "This file isn't ready to remove. Refresh the page to see its current status." };
  }

  let cleanupError: Error | null = null;

  try {
    if (cleanupProvider === "r2") {
      await checkPreviewReferences(supabase, storagePath);
      await deleteR2ObjectForCleanup(storagePath);
    } else {
      const { error } = await supabase.storage.from(PHOTOGRAPH_BUCKET).remove([storagePath]);

      if (error) throw error;
    }
  } catch (error) {
    cleanupError = error instanceof Error ? error : new Error("Unknown R2 cleanup error.");
  }

  if (cleanupError) {
    console.error("admin_storage_cleanup_retry_failed", {
      code: cleanupErrorCode(cleanupError),
    });
    return { error: "We couldn't remove this file. Please try again later." };
  }

  const { error: resolveError } = await supabase.rpc("resolve_storage_cleanup_job", {
    job_storage_path: storagePath,
  });

  if (resolveError) {
    console.error("admin_storage_cleanup_resolution_failed", {
      code: cleanupErrorCode(resolveError),
    });
    return { error: "The file was removed, but its notice could not be cleared. Please try again." };
  }

  invalidatePhotographsAndPalettes();
  revalidatePath("/admin/photos");
  return { message: "Unused file removed." };
}
