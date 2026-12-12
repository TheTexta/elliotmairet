"use client";

import { getImageProps, type ImageProps } from "next/image";
import type { SyntheticEvent } from "react";

import photographImageLoader from "@/lib/photographs/image-loader";
import { preparePhotoPage, revealPhotoPage } from "./photo-transition";
import { hasScrollReset } from "./transition-link";

function mountHero(image: HTMLImageElement | null) {
  if (image && (hasScrollReset("gallery-to-photo") || hasScrollReset("photo-to-photo"))) {
    return preparePhotoPage(image);
  }
}

// Owning the load event lets React commit without waiting for the eager image.
function heroSettled(event: SyntheticEvent<HTMLImageElement>) {
  void revealPhotoPage(event.currentTarget);
}

export function FadingImage({ hero, ...props }: ImageProps & { hero?: boolean }) {
  // Keep the generated srcset out of the serialized component payload.
  const { props: imageProps } = getImageProps({
    ...props,
    loader: photographImageLoader,
  });

  return (
    // getImageProps supplies the same optimized responsive sources as next/image.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...imageProps}
      alt={props.alt}
      data-photograph=""
      onError={hero ? heroSettled : undefined}
      onLoad={hero ? heroSettled : undefined}
      ref={hero ? mountHero : undefined}
      style={props.style}
    />
  );
}
