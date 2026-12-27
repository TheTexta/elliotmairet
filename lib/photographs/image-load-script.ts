// Runs in the initial head, before the image markup or React hydration. Native
// eager images remain visible if this script fails; deferred thumbnails have
// their own observer and a disabled-JavaScript fallback.
export function photographImageLoadScript(thumbnailMargin: number) {
  return `(() => {
  const seen = new WeakSet();
  const revealedMatches = new WeakMap();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function reveal(image) {
    if (!(image instanceof HTMLImageElement) || !image.hasAttribute('data-photograph') ||
        !image.complete || !image.naturalWidth || seen.has(image) ||
        image.hasAttribute('data-page-fade')) return;
    seen.add(image);
    const thumbnail = image.closest('[data-thumbnail]');
    if (thumbnail) {
      thumbnail.dataset.thumbnail = 'loaded';
      const grid = thumbnail.closest('[data-colour-results]');
      if (grid) {
        const href = thumbnail.closest('a').href;
        let links = revealedMatches.get(grid);
        if (!links) revealedMatches.set(grid, links = new Set());
        if (links.has(href)) return;
        links.add(href);
      }
    }
    const target = thumbnail || image;
    if (!reducedMotion.matches && target.animate) {
      target.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 300,
        easing: 'cubic-bezier(0, 0, 0.2, 1)'
      });
    }
  }

  document.addEventListener('load', event => reveal(event.target), true);
  // Cached images and images inserted by client-side navigation may already
  // be complete when they enter the document.
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        reveal(node);
        node.querySelectorAll('img[data-photograph]').forEach(reveal);
      }
    }
  }).observe(document, { childList: true, subtree: true });
  document.querySelectorAll('img[data-photograph]').forEach(reveal);

  document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'interactive') return;
    if (location.hash || performance.getEntriesByType('navigation')[0]?.type !== 'navigate') return;
    const margin = ${thumbnailMargin};
    const bottom = document.documentElement.clientHeight + margin;
    const right = document.documentElement.clientWidth;
    const images = document.querySelectorAll('[data-thumbnail] img[data-deferred-photograph]:not([src])');
    const nearby = Array.from(images).filter(image => {
      if (image.closest('[data-colour-results]')) return false;
      const rect = image.getBoundingClientRect();
      return rect.width && rect.height && rect.top <= bottom && rect.bottom >= -margin &&
        rect.left <= right && rect.right >= 0;
    });
    for (const image of nearby) {
      if (image.dataset.thumbnailSrcset) image.srcset = image.dataset.thumbnailSrcset;
      image.src = image.dataset.thumbnailSrc;
    }
  }, { once: true });
})();`;
}
