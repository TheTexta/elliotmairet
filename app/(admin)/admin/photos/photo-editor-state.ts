import type { TextField, TextSources } from "@/lib/photographs/text";
import type { Photograph } from "@/lib/photographs/types";

export function createPhotoEditor(photo: Photograph) {
  const values = {
    title: photo.title ?? "", description: photo.description ?? "", altText: photo.altText ?? "",
    capturedAt: photo.capturedAt ?? "", captionMode: photo.captionMode ?? "description",
    customCaption: photo.customCaption ?? "",
  };
  const sources: Partial<TextSources> = photo.textSources ?? (photo.textMetadataAvailable ? {} : {
    title: photo.title ? "manual" : "unset", description: photo.description ? "manual" : "unset",
    alt_text: photo.altText ? "manual" : "unset",
  });
  return { values, saved: values, manualFields: [] as TextField[], revision: photo.textRevision,
    seenRevision: photo.textRevision, sources };
}

export type PhotoEditor = ReturnType<typeof createPhotoEditor>;

export function photoEditorDirty(editor: PhotoEditor) {
  return editor.manualFields.length > 0 || JSON.stringify(editor.values) !== JSON.stringify(editor.saved);
}

export function refreshPhotoEditor(editor: PhotoEditor, photo: Photograph, pending: boolean): PhotoEditor {
  if (pending || photo.textRevision <= editor.revision || photo.textRevision < editor.seenRevision) return editor;
  // A revision-based React key would discard dirty forms. Observe the incoming
  // revision, but retain their values and original optimistic-write revision.
  if (!photoEditorDirty(editor)) return createPhotoEditor(photo);
  return photo.textRevision === editor.seenRevision ? editor : { ...editor, seenRevision: photo.textRevision };
}

export function discardPhotoEdits(editor: PhotoEditor, photo: Photograph): PhotoEditor {
  return photo.textRevision >= editor.revision ? createPhotoEditor(photo)
    : { ...editor, values: editor.saved, manualFields: [] };
}
