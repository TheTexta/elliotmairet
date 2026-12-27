"use client";

import Link from "next/link";
import { useActionState, useState, useTransition, type TransitionStartFunction } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { Action, Field, Select } from "@/lib/shared-cms/react";
import type { MediaInventory, MediaItem } from "@/lib/media/inventory";
import type { AdminActionState } from "../actions";
import { useAdminConfirm } from "../confirm-provider";
import { useUnsavedChanges } from "../photos/unsaved-changes";
import { removeUnusedMediaAction } from "./actions";

const storeLabels = { "r2-published": "R2 · published", "r2-staging": "R2 · private staging", supabase: "Supabase · legacy" };
const statusLabels = { referenced: "In use", waiting: "Upload safety window", unused: "Verified unused", unknown: "Needs inspection", "inspect-only": "Inspect only" };
function formatBytes(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

function RemoveMediaButton({ item, startRemoval }: { item: MediaItem; startRemoval: TransitionStartFunction }) {
  const confirm = useAdminConfirm();
  const [state, action, pending] = useActionState<AdminActionState, FormData>(async (previous, data) => {
    try { return await removeUnusedMediaAction(item.id, item.fingerprint!, previous, data); }
    catch (error) { unstable_rethrow(error); return { error: "Removal could not be confirmed. Refresh Media and inspect cleanup before retrying." }; }
  }, {});
  return <div aria-busy={pending}>
    <Action type="button" tone="danger" loading={pending} loadingLabel="Removing…" disabled={pending || Boolean(state.message)} onClick={async () => {
      if (pending || !await confirm({
        title: "Permanently remove unused media?",
        description: `Remove “${item.path}” from ${storeLabels[item.store]}, including any listed previews and generated delivery source? ${item.files.length} currently listed file(s) are covered by this cleanup. This cannot be undone. Catalogue photographs are protected; ownership, usage and the file manifest will be checked again before removal.`,
        confirmLabel: "Permanently remove", destructive: true,
      })) return;
      const data = new FormData();
      data.set("confirmation", "permanently-remove");
      startRemoval(() => action(data));
    }}>{state.message ? "Removed" : "Permanently remove"}</Action>
    {state.error ? <p className="mt-3 max-w-prose text-sm leading-6" role="alert">{state.error}</p> : null}
    {state.message ? <p className="mt-3 text-sm" role="status">{state.message}</p> : null}
  </div>;
}

function InspectMedia({ item, startRemoval }: { item: MediaItem; startRemoval?: TransitionStartFunction }) {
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
          <p>{file.path.startsWith("__image-variants/") ? "Generated preview" : file.path.startsWith("__image-sources/") ? "Generated delivery source" : "Original"} · {formatBytes(file.bytes)}</p>
          <p>{file.path}</p>
          <p>Modified {file.modified} · Version {file.version}</p>
        </li>)}</ul> : <p className="mt-2 text-sm leading-6">No stored file found. The reservation may still need cleanup.</p>}
      </section>
      {item.references.length ? <section aria-label="Catalogue usage">
        <h2 className="text-base font-medium">Catalogue usage</h2>
        <ul className="mt-2">{item.references.map(photo => <li key={photo.id}><Link prefetch={false} className="admin-back-link wrap-anywhere" href={`/admin/photos/${photo.id}/edit`}>Open {photo.filename} in Photos</Link></li>)}</ul>
      </section> : null}
      {item.job ? <p className="wrap-anywhere text-sm leading-6">Tracked {item.job.operation} · Safety window ends {item.job.not_before}.</p> : null}
      {startRemoval && item.store !== "supabase" && item.job?.storage_provider === "r2" && item.status === "unused" && item.fingerprint
        ? <RemoveMediaButton item={item} startRemoval={startRemoval} />
        : null}
      {item.job ? <Link prefetch={false} className="admin-back-link" href="/admin/photos/tools#file-maintenance">File maintenance</Link> : null}
    </div>
  </details>;
}

export function MediaLibrary({ inventory, deletionEnabled = false }: { inventory: MediaInventory; deletionEnabled?: boolean }) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [refreshing, startRefresh] = useTransition();
  const [removing, startRemoval] = useTransition();
  useUnsavedChanges(removing, removing);
  const query = search.trim().toLocaleLowerCase();
  const matches = inventory.items.filter(item => (status === "all" || item.status === status)
    && [item.filename, item.path, item.store, ...item.files.map(file => file.path)].some(value => value.toLocaleLowerCase().includes(query)));
  return <fieldset disabled={removing} className="min-w-0 max-w-5xl">
    <p className="max-w-prose text-sm leading-6">{deletionEnabled ? "Only verified unused R2 files can be removed." : "Inspection only. File deletion is disabled."} Repository assets and external embeds are not included.</p>
    <div className="my-4 flex flex-wrap items-center gap-4">
      <Action type="button" tone="secondary" onClick={() => startRefresh(() => router.refresh())} disabled={refreshing} loading={refreshing} loadingLabel="Refreshing…">Refresh inventory</Action>
      <Link prefetch={false} className="admin-back-link" href="/admin/photos">Photos</Link>
      <Link prefetch={false} className="admin-back-link" href="/admin/photos/tools#file-maintenance">File maintenance</Link>
    </div>
    {inventory.issues.length ? <div className="my-6 border border-border p-4" role="alert">
      <h2 className="text-base font-medium">Inventory checks incomplete — removal disabled</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6">{inventory.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
      <p className="mt-2 text-sm leading-6">Partial inventory cannot confirm unused files. Restore the missing checks, then refresh.</p>
    </div> : null}
    <div className="my-6 grid gap-4 sm:grid-cols-[2fr_1fr]">
      <Field id="media-search" label="Find media"><input id="media-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Filename or storage path" /></Field>
      <Field id="media-status" label="Filter media">{binding => <Select {...binding} value={status} onChange={event => setStatus(event.target.value)}>
        <option value="all">All media</option>{Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </Select>}</Field>
    </div>
    <p className="mb-4 text-sm" role="status">{matches.length} of {inventory.items.length} media records</p>
    {matches.length ? matches.map(item => <InspectMedia key={`${item.id}:${item.fingerprint}`} item={item} startRemoval={deletionEnabled ? startRemoval : undefined} />)
      : <p className="border-t border-border py-6 text-sm leading-6">{inventory.items.length ? "No media matches this search. Try another filename or filter." : inventory.issues.length ? "No records could be verified yet." : "No editor-managed uploads or stored files were found."}</p>}
  </fieldset>;
}
