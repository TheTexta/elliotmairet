import { unstable_cache } from "next/cache";

import { getGallerySnapshot } from "@/lib/photographs/queries";
import { planColourMasonryLayouts } from "@/lib/photographs/plan-colour-masonry";
import { photographUrl } from "@/lib/photographs/storage";
import { getSiteContent } from "@/lib/site-content/queries";
import { photographImageAlt, serializeJsonLd, websiteJsonLd } from "@/lib/seo";

import { ContentFrame } from "./content-frame";
import { ColourPhotoGallery } from "./colour-photo-gallery";
import { ScrollToTop } from "./scroll-to-top";

function planColumns(photographs: Awaited<ReturnType<typeof getGallerySnapshot>>["photographs"]) {
  const indexes = new Map(photographs.map((photograph, index) => [photograph.id, index]));
  const layouts = planColourMasonryLayouts(photographs);
  return {
    mobile: layouts.mobile.map((column) => column.map(({ id }) => indexes.get(id)!)),
    desktop: layouts.desktop.map((column) => column.map(({ id }) => indexes.get(id)!)),
  };
}

export async function GalleryView() {
  const [{ photographs, revision }, siteContent] = await Promise.all([
    getGallerySnapshot(),
    getSiteContent(),
  ]);
  const columnPlans = revision === null
    ? planColumns(photographs)
    : await unstable_cache(async () => planColumns(photographs), ["gallery-columns-v1", revision], {
        revalidate: 86400,
      })();

  return (
    <>
      <script
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(websiteJsonLd(siteContent.seoDescription)),
        }}
        type="application/ld+json"
      />
      <main className="min-h-svh bg-white">
        <ScrollToTop routeKey="gallery" transitionTypes="photo-to-gallery" />
        <ContentFrame>
          <div data-nosnippet="" className="pt-[calc(2*var(--gallery-gap)+1cap)] sm:pt-4">
            <ColourPhotoGallery
              columnPlans={columnPlans}
              photographs={photographs.map((photograph) => ({
                ...photograph,
                imageUrl: photographUrl(photograph.storagePath),
                alt: photographImageAlt(photograph, "") || undefined,
                palette: photograph.palette.map(({ hex }) => hex),
              }))}
            />
          </div>
        </ContentFrame>
      </main>
    </>
  );
}
