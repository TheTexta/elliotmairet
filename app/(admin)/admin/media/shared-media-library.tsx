"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import { createMediaClient, type Asset, type MediaKind } from "@/lib/dextery-media/dextery-media";
import { sharedMediaPath } from "@/lib/media/shared-path";
import { Action, Field, Select } from "@/lib/shared-cms/react";
import { SharedMediaPreview } from "./shared-media-preview";
import { SharedMediaUpload } from "./shared-media-upload";

const client = createMediaClient(sharedMediaPath);
const pageSize = 24;
const kinds: Record<MediaKind, string> = {
  video: "Video", image: "Image", gif: "GIF", audio: "Audio", document: "Document",
};
const statuses: Record<Asset["status"], string> = {
  uploading: "Upload incomplete", processing: "Processing", ready: "Ready", published: "Published", failed: "Failed",
};

function RetryProcessing({ id, refresh }: { id: string; refresh: () => void }) {
  const [pending, startRetry] = useTransition();
  const [error, setError] = useState("");
  return <div>
    <Action type="button" tone="secondary" disabled={pending} loading={pending} loadingLabel="Retrying…"
      onClick={() => startRetry(async () => {
        setError("");
        try { await client.retry(id); }
        catch { setError("Retry could not be confirmed. Check the updated status before trying again."); }
        finally { refresh(); }
      })}>Retry processing</Action>
    {error ? <p className="mt-2 text-sm" role="alert">{error}</p> : null}
  </div>;
}

type View = { kind: MediaKind | ""; query: string; offset: number };
type List = { view: View; revision: number } & (
  { data: Awaited<ReturnType<typeof client.list>>; error?: never } | { data?: never; error: string }
);

export function SharedMediaLibrary() {
  const [view, setView] = useState<View>({ kind: "", query: "", offset: 0 });
  const [search, setSearch] = useState("");
  const [list, setList] = useState<List>();
  const [revision, setRevision] = useState(0);
  const [previewId, setPreviewId] = useState<string>();
  const [resume, setResume] = useState<{ asset: Asset; selection: number }>();
  const [transferActive, setTransferActive] = useState(false);
  const result = list?.view === view ? list : undefined;
  const loading = result?.revision !== revision;
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const data = await client.list({ kind: view.kind || undefined, q: view.query || undefined, offset: view.offset, limit: pageSize });
        if (!current) return;
        setList({ view, revision, data });
        if (data.items.some(asset => asset.status === "processing")) timer = setTimeout(() => { void load(); }, 4000);
      } catch {
        if (current) setList({ view, revision, error: "Shared media could not be loaded. Refresh the library to try again." });
      }
    }
    void load();
    return () => { current = false; clearTimeout(timer); };
  }, [view, revision]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPreviewId(undefined);
    setView({ ...view, query: search.trim(), offset: 0 });
  }

  const { data, error } = result ?? {};

  return <section className="mb-8 max-w-5xl" aria-labelledby="shared-media-heading">
    <h2 id="shared-media-heading" className="text-xl font-medium">Shared library</h2>
    <p className="mt-2 max-w-prose text-sm leading-6">
      Upload and preview files privately. For the public photograph catalogue, use Photos and Upload in the workspace header.
    </p>
    <SharedMediaUpload key={resume?.selection ?? 0} client={client} resume={resume?.asset ?? null} onBusyChange={setTransferActive} onUpdate={refresh} />
    <form onSubmit={submitSearch} className="my-6 flex flex-wrap items-end gap-3">
      <div className="w-full sm:w-72">
        <Field id="shared-media-search" label="Find shared media">{binding =>
          <input {...binding} type="search" maxLength={255} value={search} onChange={event => setSearch(event.target.value)} />
        }</Field>
      </div>
      <Action type="submit" tone="secondary">Search</Action>
      <div className="w-full sm:w-40">
        <Field id="shared-media-kind" label="File type">{binding =>
          <Select {...binding} value={view.kind} onChange={event => {
            setPreviewId(undefined);
            setView({ ...view, kind: event.target.value as View["kind"], offset: 0 });
          }}>
            <option value="">All types</option>
            {Object.entries(kinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </Select>
        }</Field>
      </div>
      <Action type="button" tone="secondary" disabled={loading} onClick={refresh}>Refresh library</Action>
    </form>
    <div aria-busy={loading}>
      {loading ? <p className="mb-4 text-sm" role="status">Loading shared media…</p> : null}
      {error ? <p className="mb-4 text-sm" role="alert">{error}</p> : null}
      {data ? <>
        <p className="mb-4 text-sm" role="status">
          {data.items.length ? `${view.offset + 1}–${view.offset + data.items.length} of ${data.total} files` : "No files on this page."}
        </p>
        {data.items.length ? <ul>{data.items.map(asset => {
          const open = previewId === asset.id;
          const canPreview = asset.status === "ready" || asset.status === "published" || asset.previewReady === true;
          const percent = asset.status === "processing" ? asset.progress?.percent : undefined;
          return <li key={asset.id} className="space-y-3 border-t border-border py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="wrap-anywhere font-medium">{asset.filename}</p>
                <p className="text-sm">{kinds[asset.kind]} · {statuses[asset.status]}{percent === undefined ? "" : ` (${percent}%)`}</p>
              </div>
              {canPreview ? <Action type="button" tone="secondary" aria-expanded={open}
                aria-label={`${open ? "Close preview for" : "Preview"} ${asset.filename}`}
                onClick={() => setPreviewId(open ? undefined : asset.id)}>{open ? "Close preview" : "Preview"}</Action> : null}
              {asset.status === "uploading" ? <Action type="button" tone="secondary" disabled={transferActive}
                aria-label={`Resume ${asset.filename}`}
                onClick={() => setResume(previous => ({ asset, selection: (previous?.selection ?? 0) + 1 }))}>Resume</Action> : null}
              {asset.status === "failed" ? <RetryProcessing id={asset.id} refresh={refresh} /> : null}
            </div>
            {asset.status === "failed" && asset.error ? <p className="wrap-anywhere text-sm">{asset.error}</p> : null}
            {open && canPreview ? <SharedMediaPreview asset={asset} client={client} /> : null}
          </li>;
        })}</ul> : <p className="border-t border-border py-4 text-sm">
          {view.query || view.kind ? "Try another filename or file type." : "Upload a file to add it to the shared library."}
        </p>}
      </> : null}
      {view.offset > 0 || (data && view.offset + pageSize < data.total) ? <div className="flex flex-wrap gap-3 border-t border-border pt-4">
        <Action type="button" tone="secondary" disabled={view.offset === 0} onClick={() => {
          setPreviewId(undefined);
          setView({ ...view, offset: Math.max(0, view.offset - pageSize) });
        }}>Previous page</Action>
        <Action type="button" tone="secondary" disabled={!data || view.offset + pageSize >= data.total} onClick={() => {
          setPreviewId(undefined);
          setView({ ...view, offset: view.offset + pageSize });
        }}>Next page</Action>
      </div> : null}
    </div>
  </section>;
}
