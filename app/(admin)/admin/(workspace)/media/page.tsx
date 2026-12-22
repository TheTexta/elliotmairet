import type { Metadata } from "next";
import { isMediaDeletionEnabled, isSharedMediaEnabled, sharedMediaConfiguration } from "@/lib/media/config";
import { readMediaInventory } from "@/lib/media/server";
import { requireAdmin } from "@/lib/supabase/admin";
import { AdminPageHeading } from "../../page-heading";
import { MediaLibrary } from "../../media/media-library";
import { SharedMediaLibrary } from "../../media/shared-media-library";

export const metadata: Metadata = { title: "Media" };

export default async function MediaPage() {
  const { supabase } = await requireAdmin();
  const inventory = await readMediaInventory(supabase);
  const sharedEnabled = isSharedMediaEnabled();
  return <main className="admin-page">
    <AdminPageHeading tabTitle title="Media" />
    {sharedEnabled ? <>
      {sharedMediaConfiguration() ? <SharedMediaLibrary /> : <p className="mb-8 text-sm" role="status">Shared media is not configured.</p>}
      <h2 className="mb-2 text-xl font-medium">Storage inventory</h2>
    </> : null}
    <MediaLibrary inventory={inventory} deletionEnabled={isMediaDeletionEnabled()} />
  </main>;
}
