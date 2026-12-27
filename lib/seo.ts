import photographImageLoader from "./photographs/image-loader.ts";
import { photographUrl } from "./photographs/storage.ts";

import type { Photograph } from "./photographs/types.ts";
import { photographCaption } from "./photographs/text.ts";

export const siteOrigin = "https://elliotmairet.com";
export const siteName = "Elliot Mairet";
export const siteMetadataBase = new URL(siteOrigin);

export function absoluteUrl(pathname: string) {
  return new URL(pathname, siteMetadataBase).toString();
}

export function photographPath(filename: string) {
  return `/gallery/${encodeURIComponent(filename)}`;
}

function normalizedText(value: string | null | undefined) {
  return value?.trim() || null;
}

function readableFilename(filename: string) {
  return filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function photographLabel(year: string) {
  return year ? `Photograph from ${year}` : "Photograph";
}

type ImageText = Pick<Photograph, "altText" | "title" | "year">;

export function photographImageAlt(photograph: ImageText, fallback = photographLabel(photograph.year)) {
  return (
    normalizedText(photograph.altText) ??
    normalizedText(photograph.title) ??
    fallback
  );
}

export function photographDisplayTitle(photograph: Photograph) {
  return normalizedText(photograph.title) || readableFilename(photograph.filename) || photographLabel(photograph.year);
}

export function photographDescription(photograph: Photograph) {
  const description = normalizedText(photograph.description);
  if (description) return description;
  const title = normalizedText(photograph.title);

  if (title) {
    const datedTitle = photograph.year ? `${title}, ${photograph.year}` : title;
    return `${datedTitle}. Photograph by ${siteName}.`;
  }

  const altText = normalizedText(photograph.altText);

  if (altText && altText.length <= 180) {
    return `${altText} Photograph by ${siteName}.`;
  }

  return `${photographLabel(photograph.year)} by ${siteName}.`;
}

export function photographSocialImage(photograph: ImageText & Pick<Photograph, "width" | "height" | "storagePath">) {
  const width = Math.min(1200, photograph.width);

  return {
    alt: photographImageAlt(photograph),
    height: Math.max(1, Math.floor(photograph.height * width / photograph.width)),
    url: photographImageLoader({
      src: photographUrl(photograph.storagePath),
      width: 1200,
      quality: 82,
    }),
    width,
  };
}

export function serializeJsonLd(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function catalogueLastModified(
  photographs: readonly Pick<Photograph, "updatedAt">[],
  siteUpdatedAt?: string,
) {
  let latest: string | undefined;
  let latestTimestamp = -Infinity;

  function consider(updatedAt: string) {
    // Date.parse truncates PostgreSQL's fractional seconds to milliseconds.
    const fraction = updatedAt.match(/\.(\d+)/)?.[1] ?? "";
    const timestamp = Date.parse(updatedAt) * 1000 + Number(fraction.padEnd(6, "0").slice(3, 6));
    if (timestamp > latestTimestamp) {
      latest = updatedAt;
      latestTimestamp = timestamp;
    }
  }

  if (siteUpdatedAt) consider(siteUpdatedAt);
  for (const photograph of photographs) consider(photograph.updatedAt);
  return latest;
}

export function websiteJsonLd(description: string) {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    description,
    name: siteName,
    publisher: {
      "@type": "Person",
      name: siteName,
      sameAs: "https://www.instagram.com/elliotmairet/",
    },
    url: siteOrigin,
  };
}

export function photographJsonLd(photograph: Photograph) {
  const canonicalPath = photographPath(photograph.filename);

  return {
    "@context": "https://schema.org",
    "@type": "ImageObject",
    contentUrl: photographUrl(photograph.storagePath),
    creator: {
      "@type": "Person",
      name: siteName,
    },
    dateCreated: photograph.capturedAt ?? undefined,
    description: photographDescription(photograph),
    caption: photographCaption(photograph) ?? undefined,
    height: photograph.height,
    name: photographDisplayTitle(photograph),
    url: absoluteUrl(canonicalPath),
    width: photograph.width,
  };
}
