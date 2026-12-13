// One observer for the whole archive; browser-native lazy thresholds can request
// several screens of photographs. Keep responsive sources dormant until nearby.
let observer: IntersectionObserver | undefined;

function loadThumbnail(image: HTMLImageElement) {
  const srcset = image.dataset.thumbnailSrcset;
  const src = image.dataset.thumbnailSrc;
  if (srcset) image.srcset = srcset;
  if (src) image.src = src;
}

export function observeThumbnail(image: HTMLImageElement | null) {
  if (!image) return;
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
  }, { rootMargin: "300px 0px" });
  observer.observe(image);
  return () => observer!.unobserve(image);
}
