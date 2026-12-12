import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

export function AdminPageHeading({ title, backHref, children, tabTitle = false }: { title: string; backHref?: string; children?: ReactNode; tabTitle?: boolean }) {
  return <div className={tabTitle ? "pt-4" : "mb-6 space-y-3"}>
    {backHref ? <Link className="admin-back-link" prefetch={false} href={backHref}><ArrowLeft aria-hidden="true" size={15} />Back to Photos</Link> : null}
    <h1 className={tabTitle ? "sr-only" : "cms-heading"}>{title}</h1>
    {children ? <div className="flex flex-wrap items-center justify-end gap-3">{children}</div> : null}
  </div>;
}
