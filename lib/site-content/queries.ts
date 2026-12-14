import { unstable_cache } from "next/cache";

import { cacheTags } from "@/lib/cache-tags";
import { createPublicClient } from "@/lib/supabase/public";

function footerDescription(footerText: string) {
  return footerText.replace(/\s+/g, " ").trim();
}

export const defaultFooterText =
  "Elliot Mairet is a Montreal based photographer from Victoria BC.\n\nAbove all else he is grateful for you";
export const defaultSeoTitle = "Elliot Mairet";
export const defaultSeoDescription = footerDescription(defaultFooterText);

export type SiteContent = {
  footerText: string;
  seoDescription: string;
  seoTitle: string;
};

type SiteContentRow = {
  footer_text: string;
  seo_title: string | null;
};

const defaultSiteContent: SiteContent = {
  footerText: defaultFooterText,
  seoDescription: defaultSeoDescription,
  seoTitle: defaultSeoTitle,
};

export const getSiteContent = unstable_cache(async (): Promise<SiteContent> => {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("site_content")
    .select("footer_text, seo_title")
    .eq("singleton", true)
    .maybeSingle();

  if (error || !data) {
    console.error("site_content_footer_read_failed", {
      message: error?.message ?? "The singleton row is missing.",
    });
    return defaultSiteContent;
  }

  const row = data as SiteContentRow;

  return {
    footerText: row.footer_text,
    seoDescription: footerDescription(row.footer_text),
    seoTitle: row.seo_title?.trim() || defaultSeoTitle,
  };
}, ["site-content", "footer", "footer-description-v3"], {
  revalidate: 86400,
  tags: [cacheTags.siteContent],
});

export async function getFooterText() {
  return (await getSiteContent()).footerText;
}

export async function readSiteContentUpdatedAt(): Promise<string | undefined> {
  const { data, error } = await createPublicClient()
    .from("site_content")
    .select("updated_at")
    .eq("singleton", true)
    .maybeSingle();

  // On a failed refresh, let ISR retain the last good sitemap.
  if (error) throw error;
  return data?.updated_at;
}
