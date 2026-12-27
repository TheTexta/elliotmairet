"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Action, GalleryFilters, ImageGallery, Notice } from "@/lib/shared-cms/react";
import { matchesPhotograph, type ArchiveFilter } from "./archive-filter";
import { ARCHIVE_BATCH_SIZE, archiveHref, archiveState, comparePhotographDates, type ArchiveState, type PhotographPreview } from "./archive-state";
import { PhotographPlaceholder, PhotographThumbnail } from "./photograph-thumbnail";
import { rememberGalleryPosition, restoreGalleryPosition } from "./gallery-position";
import { metadataSheet } from "./metadata-sheet";

const Thumbnail = memo(PhotographThumbnail);

export function PhotographArchive({ photographs, automaticAlt = false, notices = [] }: {
  photographs: PhotographPreview[]; automaticAlt?: boolean | null; notices?: string[];
}) {
  const params = useSearchParams();
  const state = archiveState(params);
  const automatic = automaticAlt !== false;
  const filter = automatic && state.filter === "hidden" ? "all" : state.filter;
  const filtered = useMemo(() => photographs
    .filter(photo => matchesPhotograph(photo, state.query, filter, automatic))
    .sort(comparePhotographDates), [photographs, state.query, filter, automatic]);
  const current = { ...state, filter };
  const href = archiveHref(current);
  const [display, setDisplay] = useState({ href, count: ARCHIVE_BATCH_SIZE });
  const [selection, setSelection] = useState<{ href: string; active: boolean; ids: string[] }>({ href, active: false, ids: [] });
  if (selection.href !== href) setSelection({ href, active: selection.active, ids: [] });
  const selectedIds = new Set(selection.href === href ? selection.ids : []);
  const selected = filtered.filter(photo => selectedIds.has(photo.id));
  if (display.href !== href) setDisplay({ href, count: ARCHIVE_BATCH_SIZE });
  const count = display.href === href ? display.count : ARCHIVE_BATCH_SIZE;
  const toolsHref = `/admin/photos/tools?returnTo=${encodeURIComponent(href)}`;
  const visible = filtered.slice(0, count);
  const hasMore = visible.length < filtered.length;
  const galleryRef = useRef<HTMLDivElement>(null);
  const revealThrough = useCallback((through: number) => {
    setDisplay(previous => {
      if (previous.href !== href) return previous;
      const nextCount = Math.min(Math.max(previous.count, Math.ceil(through / ARCHIVE_BATCH_SIZE) * ARCHIVE_BATCH_SIZE), filtered.length);
      return nextCount === previous.count ? previous : { href, count: nextCount };
    });
  }, [href, filtered.length, setDisplay]);
  useEffect(() => restoreGalleryPosition(href, savedCount => {
    setDisplay({ href, count: Math.max(ARCHIVE_BATCH_SIZE, Math.min(savedCount, filtered.length)) });
  }), [href, filtered.length]);

  useEffect(() => {
    const gallery = galleryRef.current;
    if (!hasMore || !gallery) return;
    if (typeof IntersectionObserver !== "function") {
      const frame = requestAnimationFrame(() => revealThrough(filtered.length));
      return () => cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(entries => {
      let through = 0;
      for (const entry of entries) {
        if (entry.isIntersecting) through = Math.max(through, Number((entry.target as HTMLElement).dataset.photographIndex) + 1);
      }
      if (through) revealThrough(through);
    }, { rootMargin: "1000px 0px" });
    gallery.querySelectorAll("[data-photograph-index]").forEach(target => observer.observe(target));
    return () => observer.disconnect();
  }, [hasMore, count, revealThrough, filtered]);

  const toggleSelection = useCallback((id: string) => {
    setSelection(previous => ({ ...previous, ids: previous.ids.includes(id)
      ? previous.ids.filter(value => value !== id) : [...previous.ids, id] }));
  }, []);
  const revealNext = useCallback(() => revealThrough(count + ARCHIVE_BATCH_SIZE), [count, revealThrough]);

  function change(next: ArchiveState) {
    window.history.replaceState(null, "", archiveHref(next));
  }
  function exportSelection() {
    const url = URL.createObjectURL(new Blob([metadataSheet(selected)], { type: "text/csv;charset=utf-8" }));
    const download = document.createElement("a");
    download.href = url;
    download.download = "elliot-metadata-review.csv";
    download.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const removed = params.get("removed");
  return <>
    <h1 className="sr-only">Photos</h1>
    <div className="mb-6 flex justify-end pt-4">
      <Button asChild><Link prefetch={false} href={`/admin/photos/upload?returnTo=${encodeURIComponent(href)}`} onClick={() => rememberGalleryPosition(href, undefined, visible.length)}><Plus aria-hidden="true" size={15} />Upload photo</Link></Button>
    </div>
    <section aria-label="Your photographs" className="min-w-0 space-y-5">
      <GalleryFilters>
        <input id="archive-search" name="archiveSearch" type="search" maxLength={200} value={state.query}
          onChange={event => change({ ...current, query: event.target.value })}
          placeholder="Title, description, filename or date" />
        <select id="archive-filter" name="archiveFilter" value={filter} onChange={event => change({ ...current, filter: event.target.value as ArchiveFilter })}>
          <option value="all">All photographs</option>
          <option value="missing">{automatic ? "Missing title or description" : "Missing text"}</option>
          <option value="undated">Capture date missing</option>
          {!automatic ? <option value="hidden">Hidden caption metadata</option> : null}
        </select>
      </GalleryFilters>
      <div className="cms-gallery-summary">
        <p role="status">{filtered.length === photographs.length ? `${photographs.length} photographs` : `${filtered.length} of ${photographs.length} photographs`}<span className="sr-only">. {visible.length} loaded.</span></p>
        <div className="cms-actions">
          <Action aria-pressed={selection.active} onClick={() => setSelection({ href, active: !selection.active, ids: [] })}>{selection.active ? "Finish selecting" : "Select photographs"}</Action>
          <Link className="admin-back-link" prefetch={false} href={toolsHref} onClick={() => rememberGalleryPosition(href, undefined, visible.length)}>Advanced photo tools</Link>
        </div>
      </div>
      <p className="text-xs">Newest capture dates first · Undated photographs last</p>
      {selection.active ? <section aria-label="Prepare selected metadata" className="space-y-3 border-y border-border py-4">
        <p role="status">{selected.length} selected from this search. Changing filters clears the selection.</p>
        <div className="cms-actions">
          <Action disabled={!filtered.length} onClick={() => setSelection({ href, active: true, ids: filtered.map(photo => photo.id) })}>Select all {filtered.length} matching</Action>
          <Action disabled={!selected.length} onClick={() => setSelection({ href, active: true, ids: [] })}>Clear selection</Action>
          <Action tone="primary" disabled={!selected.length} onClick={exportSelection}>Export metadata review sheet</Action>
        </div>
        {selected.length ? <details>
          <summary className="min-h-11 cursor-pointer py-3 text-sm">Review {selected.length} selected photographs</summary>
          <Notice>The CSV does not save or import changes. Check generated text against each photograph, then save in its editor. Saved metadata is public.</Notice>
          <ul className="divide-y divide-border">
            {selected.map(photo => <li className="flex flex-wrap justify-between gap-2 py-3 text-sm" key={photo.id}>
              <Link prefetch={false} className="underline" href={`/admin/photos/${photo.id}/edit?returnTo=${encodeURIComponent(href)}`}
                onClick={() => rememberGalleryPosition(href, photo.id, Math.max(visible.length, filtered.indexOf(photo) + 1))}>Edit {photo.filename}{photo.title ? ` · ${photo.title}` : ""}</Link>
              <span>{photo.capturedAt || "Capture date missing"}{!photo.title?.trim() || !photo.description?.trim() ? " · Text incomplete" : ""}{!photo.altText?.trim() ? " · Alt text missing" : ""}</span>
            </li>)}
          </ul>
        </details> : null}
      </section> : null}
      {removed === "done" || removed === "pending" ? <p role="status" className="border border-border p-3 text-sm">Photograph removed from the public archive.{removed === "pending" ? <> File removal is still tracked. <Link href={`${toolsHref}#file-maintenance`} className="underline">Review file maintenance</Link>.</> : null}</p> : null}
      {notices.length ? <div role="status" className="space-y-1 text-sm leading-6">{notices.map(notice => <p key={notice}>{notice}</p>)}<Link prefetch={false} href={toolsHref} className="admin-back-link">Review text and file maintenance</Link></div> : null}
      {visible.length ? <ImageGallery gridRef={galleryRef} label="Photograph thumbnails">
        {/* Reserve every ratio slot so revealing previews cannot reflow rows or grow the page. */}
        {filtered.map((photo, index) => index < visible.length
          ? <Thumbnail key={photo.id} photograph={photo} returnHref={href} renderedCount={visible.length}
            selected={selectedIds.has(photo.id)}
            onSelect={selection.active ? toggleSelection : undefined}
            onFocus={hasMore && index >= visible.length - 8 ? revealNext : undefined} />
          : <PhotographPlaceholder key={photo.id} photograph={photo} index={index} />)}
      </ImageGallery> : <div className="space-y-4 border-y border-border py-8 text-sm">
        <p>{photographs.length ? "No photographs match this search." : "No photographs yet. Upload your first photograph."}</p>
        {photographs.length ? <Button type="button" variant="outline" onClick={() => change({ query: "", filter: "all" })}>Clear filters</Button> : null}
      </div>}
    </section>
  </>;
}
