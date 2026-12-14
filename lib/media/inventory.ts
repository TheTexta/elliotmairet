import { createHash } from "node:crypto";
import { isPhotographJpeg, variantOwnerPrefix, variantPrefix } from "../r2/variant-keys.ts";

export type MediaStore = "r2-published" | "r2-staging" | "supabase";
export type MediaR2Scopes = Record<Exclude<MediaStore, "supabase">, string>;
export type MediaObject = {
  store: MediaStore;
  path: string;
  bytes: number;
  modified: string;
  version: string;
};
export type MediaPhotograph = { id: string; storage_path: string; filename: string };
export type MediaJob = {
  photograph_id: string;
  storage_path: string;
  storage_provider: "r2" | "supabase";
  operation: "upload" | "delete" | "cleanup";
  not_before: string;
  updated_at: string;
};
export type MediaRegistry = { photographs: MediaPhotograph[]; jobs: MediaJob[] };
export type MediaItem = {
  id: string;
  store: MediaStore;
  path: string;
  filename: string;
  files: MediaObject[];
  references: MediaPhotograph[];
  status: "referenced" | "waiting" | "unused" | "unknown" | "inspect-only";
  reason: string;
  job: MediaJob | null;
  fingerprint: string | null;
  r2Scope: string | null;
};
export type MediaInventory = { items: MediaItem[]; issues: string[] };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stores = new Set(["r2-published", "r2-staging", "supabase"]);
export function safeMediaPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024
    && !/[\\\u0000-\u001f\u007f%]/.test(value)
    && value.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..");
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const timestamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

export function parseMediaRegistry(value: unknown): MediaRegistry {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.photographs) || !Array.isArray(value.jobs)
    || value.photographs.length + value.jobs.length > 20_000) throw Error("Incomplete media registry.");
  const photographs: MediaPhotograph[] = [];
  const jobs: MediaJob[] = [];
  const photoIds = new Set<string>(), paths = new Set<string>();
  for (const row of value.photographs) {
    if (!record(row) || typeof row.id !== "string" || !uuid.test(row.id) || !safeMediaPath(row.storage_path)
      || typeof row.filename !== "string" || photoIds.has(row.id)) throw Error("Invalid media reference.");
    photoIds.add(row.id);
    photographs.push({ id: row.id, storage_path: row.storage_path, filename: row.filename });
  }
  for (const row of value.jobs) {
    if (!record(row) || typeof row.photograph_id !== "string" || !uuid.test(row.photograph_id)
      || !safeMediaPath(row.storage_path) || paths.has(row.storage_path)
      || (row.storage_provider !== "r2" && row.storage_provider !== "supabase")
      || !["upload", "delete", "cleanup"].includes(String(row.operation))
      || !timestamp(row.not_before) || !timestamp(row.updated_at)) throw Error("Invalid media reservation.");
    paths.add(row.storage_path);
    jobs.push(row as MediaJob);
  }
  return { photographs, jobs };
}

export function mediaDerivativePath(path: string) {
  return `__image-sources/${createHash("sha256").update(path).digest("hex")}.webp`;
}
export function mediaJobStore(job: MediaJob): MediaStore {
  return job.storage_provider === "supabase" ? "supabase"
    : /^staging\//i.test(job.storage_path) ? "r2-staging" : "r2-published";
}
function idFor(store: MediaStore, path: string) {
  return createHash("sha256").update(`${store}\0${path}`).digest("hex");
}

export function buildMediaInventory(
  registry: MediaRegistry, objects: MediaObject[], issues: string[] = [],
  r2Scopes: Partial<MediaR2Scopes> = {}, now = Date.now(),
): MediaInventory {
  const problems = [...issues];
  const files = new Map<string, MediaObject>();
  for (const object of objects) {
    const id = idFor(object.store, object.path);
    if (!stores.has(object.store) || !safeMediaPath(object.path) || !Number.isSafeInteger(object.bytes) || object.bytes < 0
      || !timestamp(object.modified) || !object.version || files.has(id)) {
      problems.push("Stored file metadata is incomplete or duplicated.");
    } else files.set(id, object);
  }
  const roots = new Map<string, { store: MediaStore; path: string }>();
  const previews = new Map<string, MediaObject[]>();
  for (const file of files.values()) {
    if (file.store === "r2-published" && file.path.startsWith("__image-variants/")) {
      const prefix = variantOwnerPrefix(file.path);
      if (prefix) {
        const group = previews.get(prefix) ?? [];
        group.push(file);
        previews.set(prefix, group);
      }
    } else if (file.store !== "r2-published" || !file.path.startsWith("__image-sources/")) roots.set(idFor(file.store, file.path), file);
  }
  for (const job of registry.jobs) {
    const store = mediaJobStore(job);
    roots.set(idFor(store, job.storage_path), { store, path: job.storage_path });
  }
  // Retain catalogue records even when their underlying object is missing.
  for (const photo of registry.photographs) {
    if (![...roots.values()].some(root => root.path === photo.storage_path)) {
      roots.set(idFor("r2-published", photo.storage_path), { store: "r2-published", path: photo.storage_path });
    }
  }
  const claimed = new Set<string>();
  const items: MediaItem[] = [];
  for (const [id, root] of roots) {
    const original = files.get(id);
    const derivativePath = mediaDerivativePath(root.path);
    const derivative = root.store === "r2-published" ? files.get(idFor(root.store, derivativePath)) : undefined;
    const prefix = root.store === "r2-published" && isPhotographJpeg(root.path) ? variantPrefix(root.path) : null;
    const ownedFiles = [original, derivative, ...(prefix ? previews.get(prefix) ?? [] : [])].filter((file): file is MediaObject => Boolean(file));
    ownedFiles.forEach(file => claimed.add(idFor(file.store, file.path)));
    const job = registry.jobs.find(job => job.storage_path === root.path && mediaJobStore(job) === root.store) ?? null;
    const references = registry.photographs.filter(photo => photo.storage_path === root.path
      || (root.store === "r2-published" && photo.storage_path === derivativePath)
      || (prefix && variantOwnerPrefix(photo.storage_path) === prefix)
      || (job && photo.id === job.photograph_id));
    const active = registry.jobs.some(other => (other.storage_path === root.path || (job && other.photograph_id === job.photograph_id))
      && Date.parse(other.not_before) > now);
    const canonicalId = /^(?:uploads|staging)\/([^/]+)\.(?:jpg|png|webp)$/i.exec(root.path)?.[1];
    const ownership = job && !/^__image-(sources|variants)\//.test(root.path)
      && (!canonicalId || canonicalId.toLowerCase() === job.photograph_id.toLowerCase())
      && (root.store !== "r2-staging" || Boolean(canonicalId));
    const r2Scope = root.store === "supabase" ? null : r2Scopes[root.store] ?? null;
    const targetVerified = typeof r2Scope === "string" && /^[a-f0-9]{64}$/.test(r2Scope);
    const status = references.length ? "referenced" : root.store === "supabase" ? "inspect-only" : active ? "waiting"
      : !problems.length && ownership && targetVerified ? "unused" : "unknown";
    const usageReason = references.length ? "Used by a catalogue photograph. Withdraw it in Photos, not Media."
      : active ? "An upload safety window is still active. No files can be removed."
        : problems.length ? "Inventory or usage checks are incomplete. Refresh before removing anything."
          : !ownership || !targetVerified ? "Editor ownership, storage target and cleanup coverage could not be verified. No removal is available."
            : "No catalogue use or active upload reservation. Tracked cleanup covers the files below.";
    const reason = root.store === "supabase"
      ? `${references.length || active ? `${usageReason} ` : ""}Legacy files are inspection-only; safe deletion is unavailable here.`
      : usageReason;
    items.push({
      id, ...root, filename: references[0]?.filename ?? root.path.split("/").at(-1)!, files: ownedFiles,
      references, status, reason, job, r2Scope,
      fingerprint: status === "unused" ? createHash("sha256").update(JSON.stringify({ root, files: ownedFiles, job, r2Scope })).digest("hex") : null,
    });
  }
  // Unattached derivatives and other unexpected objects remain visible, never deletable.
  for (const [id, file] of files) {
    if (!claimed.has(id)) items.push({
      id, store: file.store, path: file.path, filename: file.path.split("/").at(-1)!, files: [file],
      references: registry.photographs.filter(photo => photo.storage_path === file.path),
      status: "unknown", reason: "This delivery file has no verified original/cleanup owner. No removal is available.",
      job: null, fingerprint: null, r2Scope: null,
    });
  }
  return { items: items.sort((a, b) => a.path.localeCompare(b.path) || a.store.localeCompare(b.store)), issues: [...new Set(problems)] };
}
