import { isPaletteHex, maxPaletteColours } from "./colour.ts";
import type { CaptionMode } from "./text";
import type { PhotographPaletteColour } from "./types";

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid catalogue snapshot.");
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function snapshotChanged(value: unknown) {
  return record(value) && value.changed === true;
}

export function decodePalette(value: unknown, id: string): PhotographPaletteColour[] {
  valid(Array.isArray(value) && value.length <= maxPaletteColours);
  const palette: PhotographPaletteColour[] = [];
  let previousRank = 0;
  for (const row of value) {
    valid(record(row) && row.photograph_id === id && isPaletteHex(row.hex));
    const { rank, weight } = row;
    valid(finite(rank) && Number.isInteger(rank) && rank > previousRank);
    valid(weight === undefined || (finite(weight) && weight >= 0 && weight <= 1));
    const oklab = "oklab_l" in row;
    const featureSpace = oklab ? "oklab" : "cielab";
    const [lightness, axisA, axisB] = oklab
      ? [row.oklab_l, row.oklab_a, row.oklab_b]
      : [row.lab_l, row.lab_a, row.lab_b];
    valid(finite(lightness) && finite(axisA) && finite(axisB));
    valid(!palette.length || palette[0].featureSpace === featureSpace);
    palette.push({ photographId: id, rank, hex: row.hex, lightness, axisA, axisB, featureSpace, weight });
    previousRank = rank;
  }
  return palette;
}

export type PhotographRow = {
  id: string;
  storage_path: string;
  filename: string;
  image_width: number;
  image_height: number;
  captured_at: string | null;
  updated_at: string;
  title: string | null;
  alt_text: string | null;
  description?: string | null;
  caption_mode?: CaptionMode;
  custom_caption?: string | null;
  text_revision?: number;
  sort_order: number | null;
};

export type CatalogueRow = PhotographRow & { palette: PhotographPaletteColour[] };

function checkPhotograph(row: unknown): asserts row is PhotographRow & { palette: unknown } {
  valid(record(row) && "palette" in row && text(row.id) && text(row.filename) && text(row.storage_path));
  valid(finite(row.image_width) && row.image_width > 0 && finite(row.image_height) && row.image_height > 0);
  valid(nullableText(row.captured_at) && text(row.updated_at) && nullableText(row.title) && nullableText(row.alt_text));
  valid(row.sort_order === null || finite(row.sort_order));
  valid(row.description === undefined || nullableText(row.description));
  valid(row.custom_caption === undefined || nullableText(row.custom_caption));
  valid(row.caption_mode === undefined || row.caption_mode === "description" ||
    row.caption_mode === "custom" || row.caption_mode === "hidden");
  valid(row.text_revision === undefined || finite(row.text_revision));
}

export function decodeCatalogue(value: unknown, includePalettes: boolean): CatalogueRow[] {
  valid(Array.isArray(value));
  const ids = new Set<string>();
  return value.map((row: unknown) => {
    checkPhotograph(row);
    if (ids.has(row.id)) throw new Error("The catalogue returned a duplicate row.");
    ids.add(row.id);
    const palette = decodePalette(row.palette, row.id);
    valid(includePalettes || !palette.length);
    return { ...row, palette };
  });
}
