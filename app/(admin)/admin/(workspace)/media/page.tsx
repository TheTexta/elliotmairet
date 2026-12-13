import type { Metadata } from "next";
import { isMediaDeletionEnabled } from "@/lib/media/config";
import { readMediaInventory } from "@/lib/media/server";
import { requireAdmin } from "@/lib/supabase/admin";
import { AdminPageHeading } from "../../page-heading";
import { MediaLibrary } from "../../media/media-library";

export const metadata: Metadata = { title: "Media" };

export default async function MediaPage() {
  const { supabase } = await requireAdmin();
  const inventory = await readMediaInventory(supabase);
  return <main className="admin-page">
    <AdminPageHeading tabTitle title="Media" />
    <MediaLibrary inventory={inventory} deletionEnabled={isMediaDeletionEnabled()} />
  </main>;
}
