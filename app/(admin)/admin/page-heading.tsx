import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

export function AdminPageHeading({ title, backHref, children }: { title: string; backHref?: string; children?: ReactNode }) {
  return <div className="mb-6 space-y-3">
    {backHref ? <Link className="admin-back-link" prefetch={false} href={backHref}><ArrowLeft aria-hidden="true" size={15} />Back to Photos</Link> : null}
    <h1 className="cms-heading">{title}</h1>
    {children ? <div className="flex flex-wrap items-center justify-end gap-3">{children}</div> : null}
  </div>;
}
