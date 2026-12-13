"use client";

import Link from "next/link";
import { startTransition, useActionState, useState, useTransition } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { MediaInventory, MediaItem } from "@/lib/media/inventory";
import type { AdminActionState } from "../actions";
import { useAdminConfirm } from "../confirm-provider";
import { removeUnusedMediaAction } from "./actions";

const storeLabels = { "r2-published": "R2 · published store", "r2-staging": "R2 · private staging", supabase: "Supabase · legacy store" };
const statusLabels = { referenced: "In use", waiting: "Upload safety window", unused: "Verified unused", unknown: "Needs inspection", "inspect-only": "Inspect only" };
function formatBytes(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

function RemoveMediaButton({ item }: { item: MediaItem }) {
  const confirm = useAdminConfirm();
  const [state, action, pending] = useActionState<AdminActionState, FormData>(async (previous, data) => {
    try { return await removeUnusedMediaAction(item.id, item.fingerprint!, previous, data); }
    catch (error) { unstable_rethrow(error); return { error: "Removal could not be confirmed. Refresh Media and inspect cleanup before retrying." }; }
  }, {});
  return <div aria-busy={pending}>
    <Button type="button" variant="destructive" disabled={pending || Boolean(state.message)} onClick={async () => {
      if (pending || !await confirm({
        title: "Permanently remove unused media?",
        description: `Remove “${item.path}” from ${storeLabels[item.store]}, including its generated delivery source if present? ${item.files.length} currently listed file(s) are covered by this cleanup. This cannot be undone. Catalogue photographs are protected; ownership, usage and the file manifest will be checked again before removal.`,
        confirmLabel: "Permanently remove", destructive: true,
      })) return;
      const data = new FormData();
      data.set("confirmation", "permanently-remove");
      startTransition(() => action(data));
    }}>{pending ? "Removing…" : state.message ? "Removed" : "Permanently remove"}</Button>
    {state.error ? <p className="mt-3 max-w-prose text-sm leading-6" role="alert">{state.error}</p> : null}
    {state.message ? <p className="mt-3 text-sm" role="status">{state.message}</p> : null}
  </div>;
}

function InspectMedia({ item, deletionEnabled }: { item: MediaItem; deletionEnabled: boolean }) {
  return <details className="min-w-0 border-t border-border py-4">
    <summary className="flex min-h-11 cursor-pointer flex-col justify-center gap-1 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <span className="min-w-0 wrap-anywhere text-base font-medium">{item.filename}</span>
      <span className="shrink-0 text-sm">{statusLabels[item.status]}</span>
    </summary>
    <div className="mt-3 space-y-4">
      <p className="wrap-anywhere text-sm">{storeLabels[item.store]} · {item.path}</p>
      <p className="max-w-prose text-sm leading-6">{item.reason}</p>
      <section aria-label={`Files for ${item.filename}`}>
        <h2 className="text-base font-medium">Stored files</h2>
        {item.files.length ? <ul className="mt-2 space-y-3">{item.files.map(file => <li className="wrap-anywhere text-sm leading-6" key={file.path}>
          <p>{file.path.startsWith("__image-sources/") ? "Generated delivery source" : "Original"} · {formatBytes(file.bytes)}</p>
          <p>{file.path}</p>
          <p>Modified {file.modified} · Version {file.version}</p>
        </li>)}</ul> : <p className="mt-2 text-sm leading-6">No stored file was found. This tracked reservation can still need cleanup resolution.</p>}
      </section>
      {item.references.length ? <section aria-label="Catalogue usage">
        <h2 className="text-base font-medium">Catalogue usage</h2>
        <p className="mt-2 max-w-prose text-sm leading-6">The archive, photograph page, sitemap and colour matching use catalogue photographs. Media never withdraws them or treats a legacy copy as unused.</p>
        <ul className="mt-2">{item.references.map(photo => <li key={photo.id}><Link prefetch={false} className="admin-back-link wrap-anywhere" href={`/admin/photos/${photo.id}/edit`}>Inspect / withdraw {photo.filename} in Photos</Link></li>)}</ul>
      </section> : null}
      {item.job ? <p className="wrap-anywhere text-sm leading-6">Tracked {item.job.operation} · Safety window ends {item.job.not_before}. Provider: {item.job.storage_provider}.</p> : null}
      {item.store !== "supabase" && item.job?.storage_provider === "r2" && item.status === "unused" && item.fingerprint
        ? deletionEnabled ? <RemoveMediaButton item={item} /> : <p className="text-sm leading-6">Permanent file deletion is disabled for this deployment.</p>
        : null}
      {item.job ? <Link prefetch={false} className="admin-back-link" href="/admin/photos/tools#file-maintenance">Open tracked file maintenance</Link> : null}
    </div>
  </details>;
}

export function MediaLibrary({ inventory, deletionEnabled = false }: { inventory: MediaInventory; deletionEnabled?: boolean }) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [refreshing, startRefresh] = useTransition();
  const query = search.trim().toLocaleLowerCase();
  const matches = inventory.items.filter(item => (status === "all" || item.status === status)
    && [item.filename, item.path, item.store, ...item.files.map(file => file.path)].some(value => value.toLocaleLowerCase().includes(query)));
  return <div className="max-w-5xl">
    <p className="max-w-prose text-sm leading-6">Inspect editor-managed uploads, legacy copies and generated delivery sources. {deletionEnabled ? "Only verified unused R2 files can be permanently removed." : "This deployment supports Media inspection only."} Legacy Supabase files are inspect-only. Repository assets and external embeds are not included.</p>
    <div className="my-4 flex flex-wrap items-center gap-4">
      <Button type="button" variant="outline" onClick={() => startRefresh(() => router.refresh())} disabled={refreshing}>{refreshing ? "Refreshing…" : "Refresh inventory"}</Button>
      <Link prefetch={false} className="admin-back-link" href="/admin/photos">Catalogue withdrawal → Photos</Link>
      <Link prefetch={false} className="admin-back-link" href="/admin/photos/tools#file-maintenance">Cleanup queue → File maintenance</Link>
    </div>
    {!deletionEnabled ? <section className="my-6 border border-border p-4" aria-label="Media deletion disabled">
      <h2 className="text-base font-medium">Media is inspection-only</h2>
      <p className="mt-2 max-w-prose text-sm leading-6">Permanent file deletion is disabled for this deployment. Files, usage and tracked cleanup remain available to inspect. Photos and File maintenance are separate existing workflows.</p>
    </section> : null}
    {inventory.issues.length ? <div className="my-6 border border-border p-4" role="alert">
      <h2 className="text-base font-medium">Inventory checks incomplete — removal disabled</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6">{inventory.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
      <p className="mt-2 text-sm leading-6">The available records below are partial, not proof that a file is unused. Refresh after the missing checks are restored.</p>
    </div> : null}
    <div className="my-6 grid gap-4 sm:grid-cols-[2fr_1fr]">
      <div><Label htmlFor="media-search">Find media</Label><Input id="media-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Filename or storage path" /></div>
      <div><Label htmlFor="media-status">Filter media</Label><NativeSelect id="media-status" value={status} onChange={event => setStatus(event.target.value)}>
        <option value="all">All media</option>{Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </NativeSelect></div>
    </div>
    <p className="mb-4 text-sm" role="status">{matches.length} of {inventory.items.length} media records. Open a record to inspect its files and usage.</p>
    {matches.length ? matches.map(item => <InspectMedia key={`${item.id}:${item.fingerprint}`} item={item} deletionEnabled={deletionEnabled} />)
      : <p className="border-t border-border py-6 text-sm leading-6">{inventory.items.length ? "No media matches this search. Try another filename or filter." : inventory.issues.length ? "No records could be verified yet." : "No editor-managed uploads or stored files were found."}</p>}
  </div>;
}
