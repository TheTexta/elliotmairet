// One observer for the whole archive; browser-native lazy thresholds can request
// several screens of photographs. Keep responsive sources dormant until nearby.
let observer: IntersectionObserver | undefined;
export const thumbnailMargin = 300;

function loadThumbnail(image: HTMLImageElement) {
  if (image.src) return;
  const srcset = image.dataset.thumbnailSrcset;
  const src = image.dataset.thumbnailSrc;
  if (srcset) image.srcset = srcset;
  if (src) image.src = src;
}

export function observeThumbnail(image: HTMLImageElement | null) {
  if (!image || image.src) return;
  if (typeof IntersectionObserver === "undefined") {
    loadThumbnail(image);
    return;
  }
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const target = entry.target as HTMLImageElement;
      loadThumbnail(target);
      observer!.unobserve(target);
    }
  }, { rootMargin: `${thumbnailMargin}px 0px` });
  observer.observe(image);
  return () => observer!.unobserve(image);
}
