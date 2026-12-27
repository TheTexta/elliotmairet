"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";

import { beginPhotoExit, cancelPhotoExit, type PhotoSource } from "./photo-transition";

type TransitionLinkProps = Omit<
  ComponentProps<typeof Link>,
  "onNavigate" | "prefetch" | "scroll" | "transitionTypes"
> & {
  resetScroll?: boolean;
  photo?: PhotoSource;
  transitionType: string;
};

let pendingScrollReset: string | undefined;

export function clearScrollReset(transitionType: string) {
  if (pendingScrollReset === transitionType) {
    pendingScrollReset = undefined;
  }
}

export function hasScrollReset(transitionType: string) {
  return pendingScrollReset === transitionType;
}

export function TransitionLink({
  photo,
  resetScroll = false,
  transitionType,
  ...props
}: TransitionLinkProps) {
  const router = useRouter();

  return (
    <Link
      {...props}
      prefetch={false}
      onNavigate={(event) => {
        if (transitionType === "photo-to-gallery") cancelPhotoExit();
        const href = props.href;
        if (photo && typeof href === "string") {
          const started = beginPhotoExit(photo, () => {
            pendingScrollReset = transitionType;
            router.push(href, { scroll: false, transitionTypes: [transitionType] });
          });
          if (started) {
            event.preventDefault();
            return;
          }
        }
        if (resetScroll) {
          pendingScrollReset = transitionType;
        }
      }}
      scroll={resetScroll ? false : undefined}
      transitionTypes={[transitionType]}
    />
  );
}
