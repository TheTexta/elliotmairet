"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";

import { cancelPhotoExit } from "./photo-transition";
import { TransitionLink } from "./transition-link";

const indexLinkClassName = "animated-index-link no-underline";

export function IndexNavigation() {
  const fromPhoto = useSelectedLayoutSegment() === "gallery";

  return (
    <nav
      className="fixed top-[var(--gallery-gap)] left-[var(--gallery-gap)] z-20 -m-0.5 flex items-start justify-between gap-1 bg-white p-0.5 text-sm [view-transition-name:gallery-header] sm:right-auto sm:flex-col sm:justify-start"
      aria-label="Index navigation"
    >
      {/* Keep the label aligned without trimming the underline's containing box. */}
      <span className="block [text-box:trim-both_cap_alphabetic]">
        {fromPhoto ? (
          <TransitionLink
            className={indexLinkClassName}
            href="/"
            resetScroll
            transitionType="photo-to-gallery"
          >
            Elliot Mairet
          </TransitionLink>
        ) : (
          <Link className={indexLinkClassName} href="/" onNavigate={cancelPhotoExit} prefetch={false}>
            Elliot Mairet
          </Link>
        )}
      </span>
    </nav>
  );
}
