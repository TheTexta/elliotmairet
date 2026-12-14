import type { MetadataRoute } from "next";

import { readPhotographs } from "@/lib/photographs/queries";
import { photographUrl } from "@/lib/photographs/storage";
import { absoluteUrl, catalogueLastModified, photographPath } from "@/lib/seo";
import { readSiteContentUpdatedAt } from "@/lib/site-content/queries";

// Cache the XML, not another daily snapshot underneath the hourly fallback.
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [photographs, siteUpdatedAt] = await Promise.all([
    readPhotographs(),
    readSiteContentUpdatedAt(),
  ]);
  const homepageLastModified = catalogueLastModified(photographs, siteUpdatedAt);

  return [
    {
      changeFrequency: "weekly",
      priority: 1,
      url: absoluteUrl("/"),
      ...(homepageLastModified ? { lastModified: homepageLastModified } : {}),
    },
    ...photographs.map((photograph) => ({
      changeFrequency: "monthly" as const,
      images: [photographUrl(photograph.storagePath)],
      lastModified: photograph.updatedAt,
      priority: 0.8,
      url: absoluteUrl(photographPath(photograph.filename)),
    })),
  ];
}
