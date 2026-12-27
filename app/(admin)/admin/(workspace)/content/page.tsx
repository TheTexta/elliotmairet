import type { Metadata } from "next";

import { readSiteContent } from "@/lib/site-content/queries";
import { requireAdmin } from "@/lib/supabase/admin";

import { ContentForm } from "../../content/content-form";
import { AdminPageHeading } from "../../page-heading";

export const metadata: Metadata = {
  title: "Site content administration",
};

export default async function AdminContentPage() {
  await requireAdmin();
  const siteContent = await readSiteContent();

  return (
    <main className="admin-page">
      <AdminPageHeading tabTitle title="Site content" />
      <ContentForm initialContent={siteContent} />
    </main>
  );
}
