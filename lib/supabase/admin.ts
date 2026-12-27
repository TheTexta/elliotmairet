import { redirect } from "next/navigation";
import { cache } from "react";

import { createClient } from "./server";
import { projectAccess } from "@/lib/shared-cms/access";

export async function getAdminSession() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authenticationError,
  } = await supabase.auth.getUser();

  if (authenticationError || !user) {
    return null;
  }

  const { data: isAdmin, error } = await supabase.rpc("is_admin");

  if (error) {
    throw new Error("Unable to verify administrator access.");
  }

  // Elliot's RPCs and RLS still use private.admin_users. Shared grants must not
  // bypass that boundary before a separately reviewed site migration.
  const mode = process.env.CMS_ACCESS_MODE;
  if (mode && mode !== "legacy" && mode !== "shadow") {
    throw new Error("Elliot shared-access cutover is not enabled.");
  }
  const allowed = await projectAccess("elliot", mode, isAdmin === true,
    () => supabase.rpc("cms_has_access", { p_project: "elliot" }));
  return allowed ? { supabase, user } : null;
}

export const requireAdmin = cache(async () => {
  const session = await getAdminSession();

  if (!session) {
    redirect("/admin/login");
  }

  return session;
});
