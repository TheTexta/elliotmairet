"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Workspace } from "@/lib/shared-cms/react";
import { SignOutButton } from "./sign-out-button";

export function AdminHeader({ uploading = false, canLeave = () => true, anonymous = false, children }: {
  uploading?: boolean; canLeave?: () => boolean; anonymous?: boolean; children?: ReactNode;
}) {
  const pathname = usePathname();
  const content = pathname.startsWith("/admin/content");
  const media = pathname.startsWith("/admin/media");
  const upload = pathname.endsWith("/upload");
  const tools = pathname.endsWith("/tools");

  function locationLabel() {
    if (anonymous) return "Sign in";
    if (content) return "Site content";
    if (media) return "Media";
    if (pathname.endsWith("/edit")) return "Photos / Edit";
    if (upload) return "Photos / Upload";
    if (tools) return "Photos / Tools";
    return "Photos";
  }

  function link(href: string, children: ReactNode, active = false) {
    return <Link href={href} prefetch={false} className="admin-nav-link" aria-current={active ? "page" : undefined}
      aria-disabled={uploading || undefined} tabIndex={uploading ? -1 : undefined}
      onClick={event => { if (!canLeave()) event.preventDefault(); }}
      onNavigate={event => { if (!canLeave()) event.preventDefault(); }}>{children}</Link>;
  }
  return <Workspace title="Elliot Mairet" className="admin-ui" site={anonymous || uploading ? null : "/"}
    account={anonymous ? link("/", "View site") : <SignOutButton disabled={uploading} onAttempt={canLeave} />}
    navigation={anonymous ? undefined : <>
        {link("/admin/photos", "Photos", !content && !media && !upload && !tools)}
        {link("/admin/photos/upload", "Upload", upload)}
        {link("/admin/media", "Media", media)}
        {link("/admin/content", "Content", content)}
        {link("/admin/photos/tools", "Tools", tools)}
    </>}>
    <p className="sr-only" role="status">{locationLabel()}</p>
    {children}
  </Workspace>;
}
