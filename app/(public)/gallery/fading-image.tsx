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

export function FadingImage({ hero, ...props }: ImageProps & { hero?: boolean }) {
  // Keep the generated srcset out of the serialized component payload.
  const { props: imageProps } = getImageProps({
    ...props,
    loader: photographImageLoader,
  });
  const deferred = !hero && props.loading === "lazy";

  return (
    <>
      {/* getImageProps retains the same responsive sources as next/image. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        {...imageProps}
        src={deferred ? undefined : imageProps.src}
        srcSet={deferred ? undefined : imageProps.srcSet}
        data-deferred-photograph={deferred ? "" : undefined}
        data-thumbnail-src={deferred ? imageProps.src : undefined}
        data-thumbnail-srcset={deferred ? imageProps.srcSet : undefined}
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
          <img {...imageProps} alt={props.alt} data-photograph="" style={props.style} />
        </noscript>
      ) : null}
    </>
  );
}
