"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useLayoutEffect, useRef, useState, type RefObject } from "react";

type Restoration = { route: string };

function withoutFragment(href: string) {
  return href.split("#", 1)[0];
}

export function GalleryHistoryRefresh() {
  const lastHrefRef = useRef("");
  const [restoration, setRestoration] = useState<Restoration>();

  // Outside Suspense so this listener is installed before Next handles a traversal.
  useLayoutEffect(() => {
    lastHrefRef.current = location.href;
    let pending: number | undefined;

    function cancelPending() {
      window.clearTimeout(pending);
    }

    function recordRestoration() {
      lastHrefRef.current = location.href;
      const gallery = location.pathname === "/" || location.pathname.startsWith("/gallery/");
      setRestoration(gallery ? { route: withoutFragment(location.href) } : undefined);
    }

    function onPopState() {
      cancelPending();
      const previous = lastHrefRef.current;
      if (previous === location.href) {
        // A hash push followed immediately by Back can beat React's commit.
        // Its hashchange follows popstate; a jump between identical URLs has none.
        pending = window.setTimeout(() => {
          if (location.href === previous) recordRestoration();
        }, 0);
      } else if (withoutFragment(previous) === withoutFragment(location.href)) {
        lastHrefRef.current = location.href;
      } else recordRestoration();
    }

    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted) return;
      // Next skips entries created by location.hash. Sync its URL before refresh.
      if (history.state === null) history.replaceState(null, "", location.href);
      recordRestoration();
    }

    window.addEventListener("popstate", onPopState, true);
    window.addEventListener("hashchange", cancelPending);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      cancelPending();
      window.removeEventListener("popstate", onPopState, true);
      window.removeEventListener("hashchange", cancelPending);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return (
    <Suspense fallback={null}>
      <RefreshOnCommit lastHrefRef={lastHrefRef} restoration={restoration} />
    </Suspense>
  );
}

function RefreshOnCommit({ lastHrefRef, restoration }: {
  lastHrefRef: RefObject<string>;
  restoration: Restoration | undefined;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const committedRoute = useRef("");
  const refreshed = useRef<Restoration>(undefined);

  useLayoutEffect(() => {
    // Keep raw query spelling (?flag vs ?flag=). Native fragments can skip a Next commit.
    if (pathname !== location.pathname) return;
    if (searchParams.toString() !== new URLSearchParams(location.search).toString()) return;
    committedRoute.current = withoutFragment(location.href);
    lastHrefRef.current = location.href;
  }, [lastHrefRef, pathname, searchParams]);

  useLayoutEffect(() => {
    // App Router commits the history destination after the popstate event.
    if (!restoration || refreshed.current === restoration) return;
    const current = restoration.route === withoutFragment(location.href);
    if (current && committedRoute.current !== restoration.route) return;
    refreshed.current = restoration;
    if (!current) return;
    // Newly mounted grids subscribe in a passive effect and already fetch on mount.
    if (pathname.startsWith("/gallery/")) window.dispatchEvent(new Event("gallery:restored"));
    router.refresh();
  }, [pathname, searchParams, restoration, router]);

  return null;
}
