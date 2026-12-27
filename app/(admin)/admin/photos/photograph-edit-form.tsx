"use client";

import { Save } from "lucide-react";
import { useActionState, useRef, useState, useTransition } from "react";
import { unstable_rethrow } from "next/navigation";
import type { PhotographWithPalette } from "@/lib/photographs/types";
import { photographCaption, type CaptionMode } from "@/lib/photographs/text";
import { savePhotographTextAction } from "./text-actions";
import { AdminInput, FormField } from "./form-controls";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useAdminConfirm } from "../confirm-provider";
import { useUnsavedChanges } from "./unsaved-changes";
import { createPhotoEditor, discardPhotoEdits, photoEditorDirty, refreshPhotoEditor } from "./photo-editor-state";
import { DeleteButton } from "./delete-button";
import { PaletteIndicator } from "./palette-indicator";
import { Action, Notice } from "@/lib/shared-cms/react";

export function PhotographEditForm({ photograph, automaticAlt = false, returnHref = "/admin/photos" }: { photograph: PhotographWithPalette; automaticAlt?: boolean | null; returnHref?: string }) {
  const confirm = useAdminConfirm();
  const [editor, setEditor] = useState(() => createPhotoEditor(photograph));
  const available = photograph.textMetadataAvailable;
  const dirty = photoEditorDirty(editor);
  const altReadOnly = automaticAlt !== false;
  const saving = useRef(false);
  const [removing, startRemoval] = useTransition();
  const [state, action, pending] = useActionState(async (previous: { error?: string; message?: string; revision?: number }, form: FormData) => {
    try {
      const submitted = { ...editor.values };
      const manual = [...editor.manualFields];
      const result = await savePhotographTextAction(photograph.id, previous, form);
      if (!result.error) {
        for (const key of ["title", "description", "altText", "customCaption"] as const) submitted[key] = submitted[key].trim();
        setEditor(current => ({ ...current, values: submitted, saved: submitted, manualFields: [],
          revision: result.revision ?? current.revision,
          seenRevision: Math.max(current.seenRevision, result.revision ?? current.revision),
          sources: { ...current.sources, ...Object.fromEntries(manual.map(field => [field, "manual" as const])) } }));
      }
      return result;
    } catch (error) { unstable_rethrow(error); return { error: "Your changes could not be saved. They are still here; try again." }; }
    finally { saving.current = false; }
  }, {});
  const refreshed = refreshPhotoEditor(editor, photograph, pending);
  if (refreshed !== editor) setEditor(refreshed);
  const values = editor.values;
  const stale = available && photograph.textRevision > editor.revision;
  const busy = pending || removing;
  useUnsavedChanges(dirty || busy, busy);

  function change<K extends keyof typeof values>(key: K, value: (typeof values)[K]) {
    const field = key === "altText" ? "alt_text" : key;
    setEditor(current => {
      const { manualFields } = current;
      const track = field === "title" || field === "description" || field === "alt_text";
      return {
        ...current,
        values: { ...current.values, [key]: value },
        manualFields: track && !manualFields.includes(field) ? [...manualFields, field] : manualFields,
      };
    });
  }
  const sources = available && photograph.textRevision === editor.revision
    ? photograph.textSources : editor.sources;
  function source(field: "title" | "description" | "alt_text") {
    switch (sources?.[field]) {
      case "manual": return "Your text · protected";
      case "ai": return "Generated · editable";
      case "unset": return "Not added";
      default: return "Text source unavailable";
    }
  }

  async function discard() {
    if (dirty && !await confirm({ title: "Discard photo edits?", description: `Discard your unsaved changes to “${photograph.filename}” and load its latest saved text?`, confirmLabel: "Discard changes", destructive: true })) return;
    setEditor(current => discardPhotoEdits(current, photograph));
  }

  return <section aria-label={`Edit photo ${photograph.filename}`} className="min-w-0">
    {sources && Object.values(sources).includes("ai") ? <div className="mb-5"><Notice>Check generated text against the photograph, including names and places. Your edits are protected from bulk generation.</Notice></div> : null}
    <form action={action} aria-label={`Edit text for ${photograph.filename}`} aria-busy={pending} className="grid min-w-0 gap-5 sm:grid-cols-2"
      onSubmit={event => {
        // Native disabled controls alone cannot stop same-turn requestSubmit.
        if (saving.current || busy || !dirty || stale) { event.preventDefault(); return; }
        saving.current = true;
      }}>
      {available ? <><input type="hidden" name="textRevision" value={editor.revision} /><input type="hidden" name="manualFields" value={JSON.stringify(editor.manualFields)} /></> : <p className="text-sm sm:col-span-2">Caption editing is not available yet. Title, alt text and capture date can still be edited.</p>}
      <input type="hidden" name="sortOrder" value={photograph.sortOrder ?? ""} />
      {stale ? <Alert role="status" className="sm:col-span-2">
        <p>This photograph has newer saved text. Your unsaved edits have been kept; load the latest version before saving.</p>
        <Action type="button" tone="secondary" disabled={busy} onClick={discard}>Load latest saved text</Action>
      </Alert> : null}
      <fieldset disabled={busy} className="contents">
        <FormField className="sm:col-span-2" label="Title">
          <AdminInput name="title" maxLength={200} value={values.title} onChange={event => change("title", event.target.value)} />
          <span className="text-xs font-normal">{source("title")}</span>
        </FormField>
        <div className="space-y-4 sm:col-span-2">
          <FormField label="Description">
            <Textarea name="description" rows={3} maxLength={1000} disabled={!available} value={values.description} onChange={event => change("description", event.target.value)} />
            <span className="text-xs font-normal">{source("description")} · Used in search and link previews.</span>
          </FormField>
          {altReadOnly ? <><input type="hidden" name="captionMode" value={values.captionMode} /><input type="hidden" name="customCaption" value={values.customCaption} /></> : <>
          <FormField label="Caption metadata">
            <NativeSelect name="captionMode" disabled={!available} value={values.captionMode} onChange={event => change("captionMode", event.target.value as CaptionMode)}>
              <option value="description">Use the description</option><option value="custom">Use a custom caption</option><option value="hidden">Hide the caption</option>
            </NativeSelect>
          </FormField>
          {values.captionMode === "custom" ? <FormField label="Custom caption">
            <Textarea name="customCaption" rows={3} maxLength={1000} disabled={!available} required value={values.customCaption} onChange={event => change("customCaption", event.target.value)} />
            <span className="text-xs font-normal">Caption metadata only; description and alt text stay unchanged.</span>
          </FormField> : <input type="hidden" name="customCaption" value={values.customCaption} />}
          <div className="space-y-1 border border-border p-3 text-sm">
            <p className="font-medium">Caption text preview</p>
            <p className="whitespace-pre-wrap wrap-anywhere">{photographCaption(values) ?? "No caption metadata."}</p>
            <p className="text-xs">Metadata only; public photo pages are image-only.</p>
            {values.captionMode !== "custom" && values.customCaption ? <p className="pt-2 text-xs">Your custom wording is saved for when you choose Custom again.</p> : null}
          </div>
          </>}
        </div>
        <details className="min-w-0 border-t border-border sm:col-span-2">
          <summary aria-label={`Alt text, date and file details for ${photograph.filename}`} className="min-h-11 cursor-pointer py-3 text-sm focus-visible:outline-2">Alt text, date and file details</summary>
          <div className="grid gap-4 pb-3 sm:grid-cols-2">
            <FormField className="sm:col-span-2" label="Image description for screen readers (alt text)">
              <Textarea name="altText" rows={3} maxLength={500} readOnly={altReadOnly} value={altReadOnly ? photograph.altText ?? "" : values.altText} onChange={altReadOnly ? undefined : event => change("altText", event.target.value)} />
              <span className="text-xs font-normal">{automaticAlt === null ? "Alt text settings unavailable. Use Check progress to reload them; manual alt editing is locked."
                : automaticAlt ? "Read-only. Regenerates after saving title or description changes. Previous alt text stays live until generation succeeds; use Check progress to refresh."
                : `${source("alt_text")} · Describe what is visible, not the caption or filename.`}</span>
              {automaticAlt && !values.description.trim() ? <span className="text-xs font-normal">Add a description to generate alt text. Clearing the description keeps the previous alt text.</span> : null}
            </FormField>
            <FormField label="Date captured"><AdminInput name="capturedAt" type="date" value={values.capturedAt} onChange={event => change("capturedAt", event.target.value)} /></FormField>
             <p className="self-end text-xs leading-5">Archive order: {photograph.sortOrder ?? "automatic"}</p>
             <div className="space-y-2 border-t border-border pt-3 text-xs sm:col-span-2">
               <p className="wrap-anywhere">Original file: {photograph.filename}</p>
               <p>{photograph.width} × {photograph.height} pixels</p>
               <p className="wrap-anywhere">Storage path: {photograph.storagePath}</p>
               <PaletteIndicator photograph={photograph} />
             </div>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
           <Action tone="primary" type="submit" disabled={!dirty || stale} loading={pending} loadingLabel="Saving…">
            <span className="inline-flex items-center gap-2"><Save aria-hidden="true" size={15} />Save changes</span>
           </Action>
          {dirty ? <Action type="button" tone="secondary" onClick={discard}>Discard changes</Action> : null}
          {state.error && dirty ? <Alert variant="destructive"><AlertDescription>{state.error}</AlertDescription></Alert> : null}
          <p className="min-w-0 wrap-anywhere text-xs" role="status">
            {pending ? "Saving your changes…" : dirty ? "Unsaved changes" : state.message ?? "All changes saved"}
          </p>
        </div>
      </fieldset>
    </form>
    <details className="mt-6 border-t border-border text-sm">
      <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline-2">Remove this photograph</summary>
      <p className="mb-2 max-w-prose text-sm">Removes this photograph from the public archive, its photograph page, colour matching and the sitemap. Existing links to its page will stop working. Other photographs are kept.</p>
      <p className="mb-3 max-w-prose text-sm">Original-file cleanup is tracked. If it remains unfinished, review Tools → File maintenance. Removal does not recall copies already held by browsers or search engines.</p>
      <DeleteButton id={photograph.id} filename={photograph.filename} returnHref={returnHref} disabled={busy}
        startRemoval={action => { if (!saving.current) startRemoval(action); }} />
    </details>
  </section>;
}
