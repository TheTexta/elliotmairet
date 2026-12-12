import { getImageProps } from "next/image";
import { preload } from "react-dom";

import photographImageLoader from "@/lib/photographs/image-loader";
import { heroImageProps } from "./image-sizes";

export type PhotoSource = { src: string; width: number; height: number };

let exit: Animation | undefined;

export function cancelPhotoExit() {
  exit?.cancel();
  exit = undefined;
  window.removeEventListener("popstate", cancelPhotoExit);
  window.removeEventListener("pagehide", cancelPhotoExit);
}

// A route ViewTransition can wait for eager images before it even captures the
// outgoing page. Start here instead, while Next fetches the destination.
export function beginPhotoExit(photo: PhotoSource, navigate: () => void) {
  const page = document.querySelector<HTMLElement>("[data-gallery-page]");
  if (!page?.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if (exit) return true;

  const { props } = getImageProps({
    ...heroImageProps(photo.src, photo.width, photo.height),
    alt: "",
    loader: photographImageLoader,
  });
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
