"use client";

import { getImageProps, type ImageProps } from "next/image";
import type { SyntheticEvent } from "react";

import photographImageLoader from "@/lib/photographs/image-loader";
import { preparePhotoPage, revealPhotoPage } from "./photo-transition";
import { hasScrollReset } from "./transition-link";
import { observeThumbnail } from "./thumbnail-loading";

function mountHero(image: HTMLImageElement | null) {
  if (image && (hasScrollReset("gallery-to-photo") || hasScrollReset("photo-to-photo"))) {
    return preparePhotoPage(image);
  }
}

// Owning the load event lets React commit without waiting for the eager image.
function heroSettled(event: SyntheticEvent<HTMLImageElement>) {
  void revealPhotoPage(event.currentTarget);
}

function responsiveImage(props: ImageProps, thumbnail?: boolean) {
  // Keep the generated srcset out of the serialized component payload.
  const { props: imageProps } = getImageProps({
    ...props,
    loader: photographImageLoader,
  });
  // Next also emits icon sizes. Keep the full high-DPR range for wide galleries.
  const srcSet = thumbnail
    ? imageProps.srcSet?.split(", ").filter(candidate => !/ (64|96|128)w$/.test(candidate)).join(", ")
    : imageProps.srcSet;
  // Next defaults src to the widest candidate (5120px). Clients that ignore
  // srcset should get a thumbnail, not a full-screen rendition.
  const src = thumbnail && typeof props.src === "string"
    ? photographImageLoader({ src: props.src, width: 640, quality: 74 })
    : imageProps.src;
  return { imageProps, src, srcSet };
}

export function preloadThumbnail(props: Omit<ImageProps, "alt">, signal: AbortSignal) {
  const { imageProps, src, srcSet } = responsiveImage({ ...props, alt: "" }, true);
  const image = new Image();
  if (imageProps.sizes) image.sizes = imageProps.sizes;
  if (srcSet) image.srcset = srcSet;
  image.src = src;
  signal.addEventListener("abort", () => {
    image.removeAttribute("src");
    image.removeAttribute("srcset");
  }, { once: true });
}

export function FadingImage({ hero, thumbnail, ...props }: ImageProps & { hero?: boolean; thumbnail?: boolean }) {
  const { imageProps, src, srcSet } = responsiveImage(props, thumbnail);
  const deferred = !hero && props.loading === "lazy";

  return (
    <>
      {/* getImageProps retains the same responsive sources as next/image. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        {...imageProps}
        src={deferred ? undefined : src}
        srcSet={deferred ? undefined : srcSet}
        suppressHydrationWarning={deferred && thumbnail}
        data-deferred-photograph={deferred ? "" : undefined}
        data-thumbnail-src={deferred ? src : undefined}
        data-thumbnail-srcset={deferred ? srcSet : undefined}
        alt={props.alt}
        data-photograph=""
        onError={hero ? heroSettled : undefined}
        onLoad={hero ? heroSettled : undefined}
        ref={hero ? mountHero : deferred ? observeThumbnail : undefined}
        style={props.style}
      />
      {deferred ? (
        <noscript>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            {...imageProps}
            src={src}
            srcSet={thumbnail ? undefined : imageProps.srcSet}
            sizes={thumbnail ? undefined : imageProps.sizes}
            alt={props.alt}
            data-photograph=""
            style={props.style}
          />
        </noscript>
      ) : null}
    </>
  );
}
