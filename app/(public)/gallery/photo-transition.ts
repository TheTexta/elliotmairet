import { getImageProps } from "next/image";
import { preload } from "react-dom";

import photographImageLoader from "@/lib/photographs/image-loader";
import { heroImageProps } from "./image-sizes";

export type PhotoSource = { src: string; width: number; height: number };

let exit: Animation | undefined;
let pendingHero: { src: string; image: HTMLImageElement; timer: number } | undefined;

// WebKit can finish a download even after its image loses both sources.
const preloadDelay = 40;

function preloadReducedMotionHero(photo: PhotoSource, props: ReturnType<typeof getImageProps>["props"]) {
  const image = new Image();
  const timer = window.setTimeout(() => {
    image.fetchPriority = "high";
    if (props.sizes) image.sizes = props.sizes;
    if (props.srcSet) image.srcset = props.srcSet;
    image.src = props.src;
  }, preloadDelay);
  pendingHero = { src: photo.src, image, timer };
  window.addEventListener("popstate", cancelPhotoExit);
  window.addEventListener("pagehide", cancelPhotoExit);
}

// On route commit the displayed image can still be using the pending request.
export function finishPhotoExit() {
  if (pendingHero) window.clearTimeout(pendingHero.timer);
  pendingHero = undefined;
  exit?.cancel();
  exit = undefined;
  window.removeEventListener("popstate", cancelPhotoExit);
  window.removeEventListener("pagehide", cancelPhotoExit);
}

export function cancelPhotoExit() {
  pendingHero?.image.removeAttribute("src");
  pendingHero?.image.removeAttribute("srcset");
  finishPhotoExit();
}

// A route ViewTransition can wait for eager images before it even captures the
// outgoing page. Start here instead, while Next fetches the destination.
export function beginPhotoExit(photo: PhotoSource, navigate: () => void) {
  const page = document.querySelector<HTMLElement>("[data-gallery-page]");
  if (!page?.animate) return false;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (exit) return !reducedMotion;
  if (pendingHero) {
    if (reducedMotion && pendingHero.src === photo.src) return false;
    cancelPhotoExit();
  }

  const { props } = getImageProps({
    ...heroImageProps(photo.src, photo.width, photo.height),
    alt: "",
    loader: photographImageLoader,
  });
  if (reducedMotion) {
    preloadReducedMotionHero(photo, props);
    return false;
  }
  preload(props.src, {
    as: "image",
    imageSrcSet: props.srcSet,
    imageSizes: props.sizes,
    fetchPriority: "high",
  });

  exit = page.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 100, easing: "ease-out", fill: "forwards",
  });
  window.addEventListener("popstate", cancelPhotoExit);
  window.addEventListener("pagehide", cancelPhotoExit);
  exit.finished.then(navigate, () => {}); // Back or an interrupted navigation.
  return true;
}

// Hide the destination before its first paint, including its palette and links.
export function preparePhotoPage(image: HTMLImageElement) {
  const page = image.closest<HTMLElement>("[data-gallery-page]");
  if (!page?.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  image.dataset.pageFade = "waiting";
  page.inert = true;
  page.style.opacity = "0";
  if (image.complete) void revealPhotoPage(image);
  return () => {
    delete image.dataset.pageFade;
    page.inert = false;
    page.style.removeProperty("opacity");
  };
}

export async function revealPhotoPage(image: HTMLImageElement) {
  if (image.dataset.pageFade !== "waiting") return;
  try {
    await image.decode();
  } catch {
    // A changed responsive source will fire another load. A failed image must
    // still leave the visitor able to navigate away.
    if (!image.complete) return;
  }
  const page = image.closest<HTMLElement>("[data-gallery-page]");
  if (!page || image.dataset.pageFade !== "waiting") return;
  image.dataset.pageFade = "visible";
  page.inert = false;
  page.style.removeProperty("opacity");
  page.animate([{ opacity: 0 }, { opacity: 1 }], 300);
}
