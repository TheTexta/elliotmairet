"use client";

import { startTransition, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { loadColourPalettes } from "@/lib/photographs/colour-palettes";
import {
  findColourMatches,
  type ColourMatch,
  type ColourSearchPhotograph,
} from "@/lib/photographs/find-colour-matches";

import { PhotoGallery, preloadColourRow } from "../photo-gallery";
import { thumbnailMargin } from "../thumbnail-loading";

const colourResultPageSize = 36;
const galleryFadeOutDurationMs = 100;
const galleryFadeInDurationMs = 300;

const desktop = "(min-width: 48rem)";
function currentColumns() {
  return matchMedia(desktop).matches ? 3 : 2;
}

function subscribeToColumns(onChange: () => void) {
  const query = matchMedia(desktop);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function waitForGalleryFadeOut(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      window.clearTimeout(timeoutId);
      signal.removeEventListener("abort", finish);
      resolve();
    };

    const timeoutId = window.setTimeout(finish, galleryFadeOutDurationMs);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export function SimilarColourGallery({
  currentFilename,
  palette,
  selectedHex,
  onSelect,
}: {
  currentFilename: string;
  palette: string[];
  selectedHex?: string;
  onSelect: (hex: string) => void;
}) {
  const [matches, setMatches] = useState<ColourMatch[]>();
  const columns = useSyncExternalStore(
    subscribeToColumns,
    currentColumns,
    () => null,
  );
  const [visibleCount, setVisibleCount] = useState(colourResultPageSize);
  const displayed = useRef<{
    catalogue?: ColourSearchPhotograph[];
    hexes: string;
    matches: ColourMatch[];
  }>(undefined);
  const resultsRef = useRef<HTMLElement>(null);
  const loadTriggerRef = useRef<HTMLDivElement>(null);
  const activeRequest = useRef<AbortController>(undefined);
  const retryPendingRef = useRef(false);
  const [validation, setValidation] = useState(0);
  const [isRetrying, setIsRetrying] = useState(false);
  const [status, setStatus] = useState<
    "idle" | "loading" | "fading-out" | "error"
  >("loading");
  const hasMore = typeof IntersectionObserver !== "undefined"
    && Boolean(matches && visibleCount < matches.length);
  const isPending = status === "loading" || status === "fading-out";
  const isSwitchingColour = isPending && matches !== undefined && !isRetrying;
  const hasPreviousResults = Boolean(matches?.length);
  const fadeDuration = status === "fading-out" ? galleryFadeOutDurationMs : galleryFadeInDurationMs;
  const paletteHexes = palette.join(",");

  function matchFeedback() {
    if (status === "error") {
      return hasPreviousResults
        ? "Colour matches didn't update. You're seeing the previous results."
        : "Colour matches didn't load.";
    }
    if (isPending) {
      const message = isRetrying ? "Trying again…" : "Finding colour matches…";
      return hasPreviousResults ? `${message} You're seeing the previous results.` : message;
    }
    return matches?.length === 0 ? "No other photographs match." : "";
  }

  function retry() {
    if (status !== "error" || retryPendingRef.current) return;
    retryPendingRef.current = true;
    setIsRetrying(true);
    setValidation((count) => count + 1);
  }

  useEffect(() => {
    function onRestore() {
      activeRequest.current?.abort();
      // Join the route refresh so a withdrawn detail can unmount before matching.
      startTransition(() => setValidation((count) => count + 1));
    }

    window.addEventListener("gallery:restored", onRestore);
    return () => window.removeEventListener("gallery:restored", onRestore);
  }, []);

  useEffect(() => {
    const trigger = loadTriggerRef.current;

    if (!trigger || !hasMore || status !== "idle") {
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisibleCount((count) => count + colourResultPageSize);
        }
      },
      { rootMargin: "1000px 0px" },
    );

    observer.observe(trigger);
    return () => observer.disconnect();
  }, [hasMore, status, visibleCount]);

  useEffect(() => {
    const hexes = selectedHex ?? paletteHexes;
    const controller = new AbortController();
    activeRequest.current = controller;

    async function loadMatches() {
      const previous = displayed.current;
      setStatus("loading");

      try {
        const photographs = await loadColourPalettes({
          forceBody: retryPendingRef.current,
          signal: controller.signal,
        });

        if (controller.signal.aborted) {
          return;
        }

        if (previous?.catalogue === photographs && previous.hexes === hexes) {
          setStatus("idle");
          return;
        }

        if (previous && previous.catalogue !== photographs) {
          const images = new Map(photographs.map(({ filename, imageUrl }) => [filename, imageUrl]));
          const remaining = previous.matches.filter(({ filename, imageUrl }) => images.get(filename) === imageUrl);
          if (remaining.length !== previous.matches.length) {
            displayed.current = { hexes: previous.hexes, matches: remaining };
            setMatches(remaining);
          }
        }

        const result = findColourMatches(photographs, hexes.split(","), currentFilename);

        if (!result) {
          throw new Error("Colour search could not match the selected palette.");
        }

        if ((previous || selectedHex) && resultsRef.current) {
          const { top } = resultsRef.current.getBoundingClientRect();
          if (top >= -thumbnailMargin && top <= window.innerHeight + thumbnailMargin) {
            preloadColourRow(result.matches, previous?.matches, currentColumns(), controller.signal);
          }
        }

        if (displayed.current?.matches.length && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          setStatus("fading-out");
          await waitForGalleryFadeOut(controller.signal);

          if (controller.signal.aborted) {
            return;
          }
        }

        displayed.current = { catalogue: photographs, hexes, matches: result.matches };
        setMatches(result.matches);
        if (previous?.hexes !== hexes) setVisibleCount(colourResultPageSize);
        setStatus("idle");
      } catch {
        if (!controller.signal.aborted) {
          setStatus("error");
        }
      } finally {
        if (!controller.signal.aborted) {
          retryPendingRef.current = false;
          setIsRetrying(false);
        }
      }
    }

    void loadMatches();

    return () => controller.abort();
  }, [currentFilename, paletteHexes, selectedHex, validation]);

  const feedback = matchFeedback();
  return (
    <>
      <nav
        aria-label="Photograph colour palette"
        className="grid w-full pb-4 h-[8vh]"
        style={{ gridTemplateColumns: `repeat(${palette.length}, minmax(0, 1fr))` }}
      >
        {palette.map((hex, index) => (
          <button
            aria-label={`Find photographs with colours close to ${hex}`}
            aria-pressed={selectedHex === hex}
            className={`palette-swatch block cursor-pointer border-0 p-0 disabled:hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#050505] ${
              selectedHex ? "scale-25 aria-pressed:scale-100" : "scale-50"
            }`}
            disabled={columns === null}
            key={`${hex}-${index}`}
            onClick={() => {
              if (selectedHex === hex) setValidation((count) => count + 1);
              else onSelect(hex);
            }}
            style={{ backgroundColor: hex }}
            title={`Find photographs with colours close to ${hex}`}
            type="button"
          />
        ))}
      </nav>

      <div className={isSwitchingColour ? "sr-only" : feedback ? "mb-4" : undefined}>
        <p aria-atomic="true" role="status">{feedback}</p>
        {status === "error" || isRetrying ? (
          <button
            aria-disabled={isRetrying}
            className="min-h-11 cursor-pointer border-0 bg-transparent px-2 py-2 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#050505] aria-disabled:cursor-wait"
            onClick={retry}
            type="button"
          >
            {isRetrying ? "Trying again…" : "Try again"}
          </button>
        ) : null}
      </div>

      <section
        ref={resultsRef}
        aria-busy={isPending}
        inert={status === "fading-out"}
        className={`transition-opacity ease-out motion-reduce:transition-none ${
          status === "fading-out" ? "opacity-0" : "opacity-100"
        }`}
        style={{ transitionDuration: `${fadeDuration}ms` }}
      >
        {matches && columns ? (
          <>
            <PhotoGallery
              ariaLabel="Photographs by closest colour match"
              columns={columns}
              photographs={hasMore ? matches.slice(0, visibleCount) : matches}
            />
            {hasMore ? (
              <div aria-hidden="true" className="h-px" ref={loadTriggerRef} />
            ) : null}
          </>
        ) : null}
      </section>
    </>
  );
}
