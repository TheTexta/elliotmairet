import { cache } from "react";

import { createPublicClient } from "@/lib/supabase/public";

function footerDescription(footerText: string) {
  return footerText.replace(/\s+/g, " ").trim();
}

export const defaultFooterText =
  "Elliot Mairet is a Montreal-based photographer from Victoria, British Columbia.\n\nHe is grateful for you.";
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

export async function readSiteContent(): Promise<SiteContent | null> {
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
    return null;
  }

  const row = data as SiteContentRow;

  return {
    footerText: row.footer_text,
    seoDescription: footerDescription(row.footer_text),
    seoTitle: row.seo_title?.trim() || defaultSeoTitle,
  };
}

export const getSiteContent = cache(async () => (await readSiteContent()) ?? defaultSiteContent);

export async function readSiteContentUpdatedAt(): Promise<string | undefined> {
  const { data, error } = await createPublicClient()
    .from("site_content")
    .select("updated_at")
    .eq("singleton", true)
    .maybeSingle();

  if (error) throw error;
  return data?.updated_at;
}
