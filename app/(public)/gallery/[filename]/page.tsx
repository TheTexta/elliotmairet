import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ViewTransition } from "react";

import {
  getPhotographByFilename,
  getPhotographPalette,
} from "@/lib/photographs/queries";
import { photographUrl } from "@/lib/photographs/storage";
import {
  absoluteUrl,
  photographDescription,
  photographDisplayTitle,
  photographImageAlt,
  photographJsonLd,
  photographPath,
  photographSocialImage,
  serializeJsonLd,
  siteName,
} from "@/lib/seo";

import { ContentFrame } from "../content-frame";
import { FadingImage } from "../fading-image";
import { heroImageProps } from "../image-sizes";
import { ScrollToTop } from "../scroll-to-top";
import { PhotographColourSelection } from "./photograph-colour-selection";

export const revalidate = 0;

export async function generateMetadata({
  params,
}: PageProps<"/gallery/[filename]">): Promise<Metadata> {
  const { filename } = await params;
  const photograph = await getPhotographByFilename(filename);

  if (!photograph) {
    return {
      robots: {
        follow: false,
        index: false,
      },
      title: "Photograph not found",
    };
  }

  const canonicalPath = photographPath(photograph.filename);
  const description = photographDescription(photograph);
  const socialImage = [photographSocialImage(photograph)];
  const title = `${photographDisplayTitle(photograph)} | ${siteName}`;

  return {
    alternates: {
      canonical: canonicalPath,
    },
    description,
    openGraph: {
      description,
      images: socialImage,
      siteName,
      title,
      type: "article",
      url: absoluteUrl(canonicalPath),
    },
    title: { absolute: title },
    twitter: {
      card: "summary_large_image",
      description,
      images: socialImage,
      title,
    },
  };
}

export default async function PhotographPage({
  params,
}: PageProps<"/gallery/[filename]">) {
  const { filename: encodedFilename } = await params;
  const photograph = await getPhotographByFilename(decodeURIComponent(encodedFilename));

  if (!photograph) {
    notFound();
  }

  const palette = await getPhotographPalette(photograph.id);
  const imageAlt = photographImageAlt(photograph);
  const imageUrl = photographUrl(photograph.storagePath);

  return (
    <ViewTransition
      default="none"
      exit={{
        "photo-to-gallery": "photo-view-fade-out",
        default: "none",
      }}
      key={photograph.filename}
    >
      <main className="min-h-svh ">
        <script
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd(photographJsonLd(photograph)),
          }}
          type="application/ld+json"
        />
        <ScrollToTop
          routeKey={photograph.filename}
          transitionTypes={["gallery-to-photo", "photo-to-photo"]}
        />
        <ContentFrame>
          <PhotographColourSelection
            key={photograph.id}
            currentFilename={photograph.filename}
            palette={palette.map(({ hex }) => hex)}
          >
            <FadingImage
              {...heroImageProps(imageUrl, photograph.width, photograph.height)}
              alt={imageAlt}
              className="block h-auto max-h-full w-[calc(100vw-32px)] max-w-full object-contain sm:w-[66.667vw]"
              hero
            />
          </PhotographColourSelection>
        </ContentFrame>
      </main>
    </ViewTransition>
  );
}
