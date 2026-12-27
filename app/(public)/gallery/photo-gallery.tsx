import { memo, type CSSProperties } from "react";
import { photographAspectRatio } from "@/lib/photographs/masonry-geometry";

import { FadingImage, preloadThumbnail } from "./fading-image";
import { galleryImageSizes } from "./image-sizes";
import { distributeGalleryItems } from "./photo-gallery-columns";
import { TransitionLink } from "./transition-link";

export type PhotoGalleryItem = {
  filename: string;
  width: number;
  height: number;
  year: string;
  imageUrl: string;
  alt?: string;
  palette?: string[];
  difference?: number;
};

function thumbnailProps({ imageUrl, width, height }: PhotoGalleryItem, square = false) {
  return {
    src: imageUrl, sizes: galleryImageSizes, quality: 74,
    width: square ? 1024 : width, height: square ? 1024 : height,
  };
}

export function preloadColourRow(
  photographs: PhotoGalleryItem[],
  previous: PhotoGalleryItem[] | undefined,
  columns: 2 | 3,
  signal: AbortSignal,
) {
  const current = previous?.slice(0, columns);
  for (const photograph of photographs.slice(0, columns)) {
    if (!current?.some(item => item.imageUrl === photograph.imageUrl)) {
      preloadThumbnail(thumbnailProps(photograph), signal);
    }
  }
}

export function GalleryItem({
  className = "",
  highPriority,
  index,
  layout,
  photograph,
  style,
}: {
  className?: string;
  highPriority?: boolean;
  index: number;
  layout: "grid" | "positioned";
  photograph: PhotoGalleryItem;
  style?: CSSProperties;
}) {
  const archiveNumber = String(index + 1).padStart(3, "0");
  const archiveLabel = photograph.year ? `${archiveNumber}, ${photograph.year}` : archiveNumber;
  const imageAlt = photograph.alt?.trim() || (photograph.difference === undefined
    ? `Archive photograph ${archiveLabel}`
    : `Photograph with a colour difference of ${photograph.difference.toFixed(1)}`);
  const prioritize = highPriority ?? (photograph.difference === undefined && index < 2);
  const hasDimensions = [photograph.width, photograph.height].every(value => Number.isFinite(value) && value > 0);
  const useSquareFallback = layout === "positioned" && !hasDimensions;

  return (
    <article
      className={`break-inside-avoid text-[#e2e1e1] ${className}`}
      style={style}
    >
      <TransitionLink
        className="block no-underline focus-visible:outline focus-visible:outline-white"
        href={`/gallery/${encodeURIComponent(photograph.filename)}`}
        photo={{ src: photograph.imageUrl, width: photograph.width, height: photograph.height }}
        resetScroll
        transitionType={photograph.difference === undefined ? "gallery-to-photo" : "photo-to-photo"}
      >
        {/* The head script can mark cached thumbnails loaded before hydration. */}
        <figure
          key={photograph.imageUrl}
          className={`group relative m-0 bg-white ${layout === "positioned" ? "" : "w-full min-h-15"}`}
          data-thumbnail="pending"
          suppressHydrationWarning
          style={hasDimensions || useSquareFallback ? { aspectRatio: 1 / photographAspectRatio(photograph) } : undefined}
        >
          <FadingImage
            {...thumbnailProps(photograph, useSquareFallback)}
            alt={imageAlt}
            className={layout === "positioned" ? "absolute inset-0 h-full w-full object-contain" : "block h-auto w-full"}
            fetchPriority={prioritize ? "high" : "auto"}
            loading={prioritize ? "eager" : "lazy"}
            thumbnail
          />
          {photograph.palette && photograph.palette.length > 0 ? (
            <div className="pointer-events-none invisible absolute top-2 right-2 z-10 hidden overflow-hidden opacity-0 shadow-[0_1px_6px_rgba(0,0,0,0.35)] transition-opacity duration-100 ease-out group-data-[thumbnail=loaded]:visible group-hover:opacity-100 motion-reduce:transition-none sm:flex [@media(scripting:none)]:visible" aria-hidden="true">
              {photograph.palette.map((hex, paletteIndex) => (
                <span className="h-3.5 w-3.5" key={`${hex}-${paletteIndex}`} style={{ backgroundColor: hex }} />
              ))}
            </div>
          ) : null}
        </figure>
      </TransitionLink>
    </article>
  );
}

const ColourResult = memo(GalleryItem);

export function PhotoGallery({
  ariaLabel,
  columns,
  photographs,
}: {
  ariaLabel: string;
  columns: 2 | 3;
  photographs: PhotoGalleryItem[];
}) {
  return (
    <section
      data-colour-results=""
      className={`grid gap-4 animate-gallery-fade-in motion-reduce:animate-none ${columns === 3 ? "grid-cols-3" : "grid-cols-2"}`}
      aria-label={ariaLabel}
    >
      {distributeGalleryItems(photographs, columns).map((column, columnIndex) => (
        <div className="flex flex-col gap-4" key={columnIndex}>
          {column.map(({ index, item }) => (
            <ColourResult key={item.filename} index={index} layout="grid" photograph={item} />
          ))}
        </div>
      ))}
    </section>
  );
}
