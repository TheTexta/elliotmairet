import { unstable_cache } from "next/cache";
import { cache } from "react";

import { cacheTags } from "@/lib/cache-tags";
import { createPublicClient } from "@/lib/supabase/public";
import {
  decodeCatalogue, decodePalette, snapshotChanged, type CatalogueRow, type PhotographRow,
} from "./catalogue-snapshot";
import type { Photograph } from "./types";

const photographCacheVersion = "2026-12-27-revision-v5";

const legacyPhotographColumns = `
  id,
  storage_path,
  filename,
  image_width,
  image_height,
  captured_at,
  updated_at,
  title,
  alt_text,
  sort_order
`;
const photographColumns = `${legacyPhotographColumns}, description, caption_mode, custom_caption, text_revision`;

function missingTextMigration(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    && (error.code === "42703" || error.code === "PGRST204");
}

function filenameYear(filename: string) {
  const match = /^((?:18|19|20)\d{2})(?:(\d{2})(\d{2}))?(?:[-_ .]|$)/.exec(filename);
  if (!match) return "";
  const [, year, month, day] = match;
  if (!month) return year;

  const date = `${year}-${month}-${day}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().startsWith(date) ? year : "";
}

function galleryPhotograph(row: PhotographRow) {
  return {
    id: row.id,
    storagePath: row.storage_path,
    filename: row.filename,
    width: row.image_width,
    height: row.image_height,
    title: row.title,
    altText: row.alt_text,
    year: row.captured_at?.slice(0, 4) ?? filenameYear(row.filename),
  };
}

function photographFromRow(row: PhotographRow): Photograph {
  return {
    ...galleryPhotograph(row),
    capturedAt: row.captured_at,
    updatedAt: row.updated_at,
    description: row.description ?? null,
    captionMode: row.caption_mode ?? "description",
    customCaption: row.custom_caption ?? null,
    textRevision: row.text_revision ?? 0,
    textMetadataAvailable: row.text_revision !== undefined,
    sortOrder: row.sort_order,
  };
}

async function directSnapshot(read: () => PromiseLike<{ data: unknown; error: unknown }>) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await read();
    if (error) throw error;
    if (!snapshotChanged(data)) return data;
  }
  throw new Error("Catalogue storage changed during both snapshot attempts.");
}

async function readCatalogueRevision(): Promise<string> {
  const { data, error } = await createPublicClient().rpc("photograph_catalogue_revision");
  if (error) throw error;
  if (typeof data !== "string" || !/^(0|[1-9]\d{0,18})$/.test(data)) {
    throw new Error("Invalid catalogue revision.");
  }
  return data;
}

function catalogueReader<T>(includePalettes: boolean, project: (row: CatalogueRow) => T) {
  const projection = includePalettes ? "catalogue-with-palettes" : "catalogue";
  const args = { include_palettes: includePalettes };
  const cached = unstable_cache(async (revision: string) => {
    const { data, error } = await createPublicClient().rpc("photograph_catalogue_snapshot_at", {
      ...args, expected_revision: revision,
    });
    if (error) throw error;
    return snapshotChanged(data) ? null : decodeCatalogue(data, includePalettes).map(project);
  }, [photographCacheVersion, "photographs", projection], {
    revalidate: 86400,
    tags: includePalettes ? [cacheTags.photographCatalogue, cacheTags.palettes] : [cacheTags.photographCatalogue],
  });

  return cache(async () => {
    if (process.env.PHOTOGRAPH_CATALOGUE_CACHE !== "off") {
      // Only a mismatch can retry. Never serve an earlier key on a failed read.
      for (let attempt = 0; attempt < 2; attempt++) {
        const revision = await readCatalogueRevision();
        const photographs = await cached(revision);
        if (photographs) return { revision, photographs };
      }
    }
    const data = await directSnapshot(() => createPublicClient().rpc("photograph_catalogue_snapshot", args));
    return { revision: null, photographs: decodeCatalogue(data, includePalettes).map(project) };
  });
}

const getPlainSnapshot = catalogueReader(false, photographFromRow);
export const getGallerySnapshot = catalogueReader(true, row => ({
  ...galleryPhotograph(row),
  palette: row.palette,
}));

export async function getPhotographs() {
  return (await getPlainSnapshot()).photographs;
}

export async function getPhotographsWithPalettes() {
  return (await getGallerySnapshot()).photographs;
}

async function readPhotographByFilename(
  filename: string,
): Promise<Photograph | null> {
  const supabase = createPublicClient();
  let { data, error } = await supabase
    .from("photographs")
    .select(photographColumns)
    .eq("filename", filename)
    .maybeSingle();

  if (missingTextMigration(error)) {
    ({ data, error } = await supabase.from("photographs").select(legacyPhotographColumns).eq("filename", filename).maybeSingle());
  }

  if (error) {
    throw error;
  }

  return data ? photographFromRow(data as PhotographRow) : null;
}

export const getPhotographByFilename = cache(readPhotographByFilename);

async function readPhotographById(
  id: string,
): Promise<Photograph | null> {
  const supabase = createPublicClient();
  let { data, error } = await supabase
    .from("photographs")
    .select(photographColumns)
    .eq("id", id)
    .maybeSingle();

  if (missingTextMigration(error)) {
    ({ data, error } = await supabase.from("photographs").select(legacyPhotographColumns).eq("id", id).maybeSingle());
  }

  if (error) {
    throw error;
  }

  return data ? photographFromRow(data as PhotographRow) : null;
}

export const getPhotographById = cache(readPhotographById);

export const getPhotographPalette = cache(async (photographId: string) => {
  const data = await directSnapshot(() => createPublicClient().rpc("photograph_palette_snapshot", {
    p_photograph_id: photographId,
  }));
  return decodePalette(data, photographId.toLowerCase());
});
