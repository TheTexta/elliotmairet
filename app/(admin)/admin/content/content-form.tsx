"use client";

import { Save } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import { useActionState, useRef, useState } from "react";

import type { SiteContent } from "@/lib/site-content/queries";
import { Action } from "@/lib/shared-cms/react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { updateSiteContentAction, type AdminActionState } from "../actions";
import { useUnsavedChanges } from "../photos/unsaved-changes";

const initialState: AdminActionState = {};
type EditableContent = Pick<SiteContent, "footerText" | "seoTitle">;

function normalizeContent(footerText: string, seoTitle: string) {
  return { footerText: footerText.replace(/\r\n?/g, "\n"), seoTitle: seoTitle.trim() };
}

export function ContentForm({ initialContent }: { initialContent: EditableContent | null }) {
  const [received, setReceived] = useState(initialContent);
  const [footerText, setFooterText] = useState(initialContent?.footerText ?? "");
  const [seoTitle, setSeoTitle] = useState(initialContent?.seoTitle ?? "");
  const [saved, setSaved] = useState(() => initialContent && normalizeContent(footerText, seoTitle));
  const saving = useRef(false);
  const [state, formAction, pending] = useActionState(async (previousState: AdminActionState, formData: FormData) => {
    const submitted = normalizeContent(String(formData.get("footerText") ?? ""), String(formData.get("seoTitle") ?? ""));
    try {
      const result = await updateSiteContentAction(previousState, formData);
      if (result.message && !result.error) setSaved(submitted);
      return result;
    } catch (error) {
      unstable_rethrow(error);
      return { error: "Site content could not be saved. Your changes are still here. Try again." };
    } finally { saving.current = false; }
  }, initialState);
  const current = normalizeContent(footerText, seoTitle);
  const dirty = saved !== null && (current.footerText !== saved.footerText || current.seoTitle !== saved.seoTitle);
  useUnsavedChanges(dirty || pending, pending);

  if (received !== initialContent) {
    setReceived(initialContent);
    if (initialContent && !dirty && !pending) {
      setFooterText(initialContent.footerText);
      setSeoTitle(initialContent.seoTitle);
      setSaved(normalizeContent(initialContent.footerText, initialContent.seoTitle));
    }
  }
  if (!saved) {
    return <p role="alert">The saved site content could not load. Reload this page to try again.</p>;
  }

  return (
    <form action={formAction} aria-label="Edit site content" aria-busy={pending} className="flex min-w-0 w-full max-w-3xl flex-col gap-6"
      onSubmit={event => {
        if (saving.current || pending || !dirty) { event.preventDefault(); return; }
        saving.current = true;
      }}>
      {!initialContent && <p role="alert">The saved site content could not be refreshed. Your edits are still here.</p>}
      <fieldset disabled={pending} className="min-w-0 space-y-5">
      <legend className="mb-4 text-base font-medium">Search and link previews</legend>
      <div className="space-y-2">
        <Label htmlFor="seoTitle">Site title</Label>
        <p className="text-sm leading-6" id="seo-title-help">Used in browser tabs, search results and shared links.</p>
      <Input
        aria-describedby="seo-title-help seo-title-count"
        disabled={pending}
        id="seoTitle"
        maxLength={120}
        name="seoTitle"
        onChange={(event) => setSeoTitle(event.target.value)}
        value={seoTitle}
      />
      <div className="text-right text-xs tabular-nums" id="seo-title-count">
        {seoTitle.length}/120 characters
      </div>
      </div>
      </fieldset>
      <Separator />
      <fieldset disabled={pending} className="min-w-0 space-y-2">
        <legend className="mb-4 text-base font-medium">Public footer</legend>
        <Label htmlFor="footerText">Footer text</Label>
        <p className="text-sm leading-relaxed" id="footer-text-help">Shown at the bottom of the site and used automatically for search results and shared links. Line breaks are preserved here; previews use a single line. Search engines may change the wording and take time to update.</p>
      <Textarea
        aria-describedby="footer-text-help footer-text-count"
        className="min-h-40 p-4"
        disabled={pending}
        id="footerText"
        maxLength={2000}
        name="footerText"
        onChange={(event) => setFooterText(event.target.value)}
        value={footerText}
      />
      <div className="text-right text-xs tabular-nums" id="footer-text-count">{footerText.length}/2,000 characters</div>
      </fieldset>
      <div className="flex min-h-11 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div aria-live="polite" aria-atomic="true" role="status" className="min-w-0 wrap-anywhere text-sm" id="footer-text-status">
          <p>{pending ? "Saving changes…" : dirty ? "Unsaved changes" : state.message || "No unsaved changes"}</p>
          {state.error ? <Alert variant="destructive"><AlertDescription>{state.error}</AlertDescription></Alert> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 sm:justify-end">
          <Action tone="primary" loading={pending} loadingLabel="Saving…"
            disabled={pending || !dirty}
            type="submit"
          >
            <span className="inline-flex items-center gap-2"><Save aria-hidden="true" size={14} strokeWidth={1.8} />Save changes</span>
          </Action>
        </div>
      </div>
    </form>
  );
}
