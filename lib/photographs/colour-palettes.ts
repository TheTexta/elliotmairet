import { isPaletteHex, maxPaletteColours } from "./colour.ts";
import type { ColourSearchPhotograph } from "./find-colour-matches.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function decodeColourPalettes(value: unknown): ColourSearchPhotograph[] {
  if (!Array.isArray(value) || !value.every((photo) =>
    isRecord(photo) &&
    typeof photo.filename === "string" && photo.filename.length > 0 &&
    isFiniteNumber(photo.width) && photo.width > 0 &&
    isFiniteNumber(photo.height) && photo.height > 0 &&
    typeof photo.year === "string" &&
    typeof photo.imageUrl === "string" && photo.imageUrl.length > 0 &&
    (photo.alt === undefined || typeof photo.alt === "string") &&
    Array.isArray(photo.palette) && photo.palette.length <= maxPaletteColours &&
    photo.palette.every((colour: unknown) =>
      isRecord(colour) &&
      isPaletteHex(colour.hex) &&
      isFiniteNumber(colour.lightness) &&
      isFiniteNumber(colour.axisA) &&
      isFiniteNumber(colour.axisB) &&
      (colour.featureSpace === "cielab" || colour.featureSpace === "oklab"),
    ),
  )) {
    throw new Error("Palette response has an invalid catalogue shape.");
  }

  return value as ColourSearchPhotograph[];
}

let validatedCatalogue: { etag: string; photographs: ColourSearchPhotograph[] } | undefined;
let latestRequest = 0;

export async function loadColourPalettes({ forceBody, signal }: {
  forceBody?: boolean;
  signal?: AbortSignal;
} = {}): Promise<ColourSearchPhotograph[]> {
  const request = ++latestRequest;
  const conditional = forceBody ? undefined : validatedCatalogue;
  const response = await fetch("/api/gallery/palettes", {
    cache: "no-store",
    headers: conditional ? { "If-None-Match": conditional.etag } : undefined,
    signal,
  });
  signal?.throwIfAborted();

  const etag = response.headers.get("ETag");
  if (response.status === 304) {
    if (conditional && etag === conditional.etag) return conditional.photographs;
    throw new Error("Palette response did not validate the stored catalogue.");
  }
  if (!response.ok) {
    throw new Error(`Palette request failed with ${response.status}.`);
  }

  const photographs = decodeColourPalettes(await response.json());
  signal?.throwIfAborted();
  if (request === latestRequest) {
    validatedCatalogue = etag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag)
      ? { etag, photographs }
      : undefined;
  }
  return photographs;
}
