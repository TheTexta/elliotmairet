import type { PhotographPreview } from "./archive-state";

// Quoted CSV still executes formula cells in common spreadsheet applications.
// Prefix those values before quoting; never export privileged storage paths.
function cell(value: string | null) {
  const safe = value && /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value ?? "";
  return `"${safe.replaceAll('"', '""')}"`;
}

export function metadataSheet(photographs: readonly PhotographPreview[]) {
  const rows = [
    ["Photograph ID", "Filename", "Capture date", "Title", "Description", "Alt text", "Review needed"],
    ...photographs.map(photo => [
      photo.id, photo.filename, photo.capturedAt, photo.title, photo.description, photo.altText,
      [!photo.capturedAt && "Capture date", !photo.title?.trim() && "Title",
        !photo.description?.trim() && "Description", !photo.altText?.trim() && "Alt text"].filter(Boolean).join("; "),
    ]),
  ];
  return "\uFEFF" + rows.map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
