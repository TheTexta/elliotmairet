import type { CSSProperties } from "react";
import { photographAspectRatio } from "@/lib/photographs/masonry-geometry";

import { FadingImage } from "./fading-image";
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
  closestHex?: string;
  difference?: number;
};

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
  layout: "grid" | "masonry" | "positioned";
  photograph: PhotoGalleryItem;
  style?: CSSProperties;
}) {
  const archiveLabel = String(index + 1).padStart(3, "0");
  const imageAlt = photograph.alt?.trim() || (photograph.difference === undefined
    ? `Archive photograph ${archiveLabel}, ${photograph.year}`
    : `Photograph with a colour difference of ${photograph.difference.toFixed(1)}`);
  const prioritize = highPriority ?? (photograph.difference === undefined && index < 2);
  const unknownDimensions = layout === "positioned"
    && ![photograph.width, photograph.height].every(value => Number.isFinite(value) && value > 0);

  return (
    <article
      className={`break-inside-avoid text-[#e2e1e1] ${className} ${
        layout === "masonry" ? "mb-4 inline-block w-full align-top" : ""
      }`}
      style={layout === "grid" ? { order: index } : style}
    >
      <TransitionLink
        className="block no-underline focus-visible:outline focus-visible:outline-white"
        href={`/gallery/${encodeURIComponent(photograph.filename)}`}
        photo={{ src: photograph.imageUrl, width: photograph.width, height: photograph.height }}
        prefetchOnIntent
        resetScroll
        transitionType={photograph.difference === undefined ? "gallery-to-photo" : "photo-to-photo"}
      >
        {/* The head script can mark cached thumbnails loaded before hydration. */}
        <figure
          className={`group relative m-0 bg-white ${layout === "positioned" ? "" : "min-h-15"}`}
          data-thumbnail="pending"
          suppressHydrationWarning
          style={layout === "positioned" ? { aspectRatio: 1 / photographAspectRatio(photograph) } : undefined}
        >
          <FadingImage
            alt={imageAlt}
            className={layout === "positioned" ? "absolute inset-0 h-full w-full object-contain" : "block h-auto w-full"}
            fetchPriority={prioritize ? "high" : "auto"}
            height={unknownDimensions ? 1024 : photograph.height}
            loading={prioritize ? "eager" : "lazy"}
            quality={74}
            sizes={galleryImageSizes}
            src={photograph.imageUrl}
            thumbnail
            width={unknownDimensions ? 1024 : photograph.width}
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

function GalleryColumns({
  className,
  columnCount,
  photographs,
}: {
  className: string;
  columnCount: number;
  photographs: PhotoGalleryItem[];
}) {
  return (
    <div className={className}>
      {distributeGalleryItems(photographs, columnCount).map(
        (column, columnIndex) => (
          <div className="flex flex-col gap-4" key={columnIndex}>
            {column.map(({ index, item: photograph }) => (
              <GalleryItem
                index={index}
                key={photograph.filename}
                layout="grid"
                photograph={photograph}
              />
            ))}
          </div>
        ),
      )}
    </div>
  );
}

export function PhotoGallery({
  ariaLabel,
  layout = "masonry",
  photographs,
}: {
  ariaLabel: string;
  layout?: "grid" | "masonry";
  photographs: PhotoGalleryItem[];
}) {
  return (
    <section
      className={`animate-gallery-fade-in motion-reduce:animate-none ${
        layout === "masonry" ? "columns-2 gap-4 md:columns-3" : ""
      }`}
      aria-label={ariaLabel}
    >
      {layout === "grid"
        ? (
            <>
              <GalleryColumns
                className="grid grid-cols-2 gap-4 md:hidden"
                columnCount={2}
                photographs={photographs}
              />
              <GalleryColumns
                className="hidden grid-cols-3 gap-4 md:grid"
                columnCount={3}
                photographs={photographs}
              />
            </>
          )
        : photographs.map((photograph, index) => (
            <GalleryItem
              index={index}
              key={photograph.filename}
              layout={layout}
              photograph={photograph}
            />
          ))}
    </section>
  );
}
