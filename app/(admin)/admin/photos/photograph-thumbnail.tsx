"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { galleryItem } from "@/lib/shared-cms/react";
import { Check } from "lucide-react";
import { photographUrl } from "@/lib/photographs/storage";
import type { PhotographPreview } from "./archive-state";
import { rememberGalleryPosition } from "./gallery-position";

function thumbnailProps({ width, height }: PhotographPreview) {
  const item = galleryItem(width, height);
  return { className: `${item.className} cms-thumbnail`, style: item.style };
}

export function PhotographPlaceholder({ photograph, index }: { photograph: PhotographPreview; index: number }) {
  return <div aria-hidden="true" data-photograph-index={index} {...thumbnailProps(photograph)} />;
}

export function PhotographThumbnail({ photograph, returnHref, renderedCount = 48, onFocus, selected, onSelect }: {
  photograph: PhotographPreview; returnHref: string; renderedCount?: number; onFocus?: () => void;
  selected?: boolean; onSelect?: (id: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const ratio = photograph.width / photograph.height;
  const preview = <>
    {failed ? <span className="absolute inset-0 overflow-auto border border-border p-2 text-xs wrap-anywhere">Preview unavailable. Edit {photograph.filename}</span>
      : <Image alt={photograph.altText ?? photograph.title ?? ""} src={photographUrl(photograph.storagePath)}
        width={photograph.width} height={photograph.height} className="absolute inset-0 h-full w-full object-contain"
        sizes={`(min-width: 1024px) min(calc(100vw - 6rem), calc(10.8rem * ${ratio})), (min-width: 640px) min(calc(100vw - 4rem), calc(10.8rem * ${ratio})), min(calc(100vw - 2rem), calc(7.2rem * ${ratio}))`}
        loading="lazy" onError={() => setFailed(true)} />}
  </>;
  const props = { id: `photograph-${photograph.id}`, title: photograph.filename,
    ...thumbnailProps(photograph), onFocus };
  if (onSelect) return <button {...props} type="button" aria-pressed={selected}
    aria-label={`Select photo ${photograph.title || photograph.filename} (${photograph.filename}), captured ${photograph.capturedAt || "date unknown"}`}
    onClick={() => onSelect(photograph.id)}>{preview}<span className="cms-gallery-mark" aria-hidden="true">{selected ? <Check size={16} /> : null}</span></button>;
  return <Link {...props} href={`/admin/photos/${photograph.id}/edit?returnTo=${encodeURIComponent(returnHref)}`}
    prefetch={false} aria-label={`Edit photo ${photograph.title || photograph.filename} (${photograph.filename})`}
    onClick={event => {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) rememberGalleryPosition(returnHref, photograph.id, renderedCount);
    }}>{preview}</Link>;
}
