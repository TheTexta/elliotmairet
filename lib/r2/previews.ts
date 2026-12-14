import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command,
  PutObjectCommand, type S3Client,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { MAXIMUM_UPLOAD_BYTES } from "../photographs/config.ts";
import { socialPreview, verifyPreview } from "./image-variants.ts";
import { isPhotographJpeg, variantOwnerPrefix, variantPrefix } from "./variant-keys.ts";

export function missingObject(error: unknown) {
  const e = error as { $metadata?: { httpStatusCode?: number }; Code?: string; code?: string; name?: string };
  return e?.$metadata?.httpStatusCode === 404 && ["NotFound", "NoSuchKey"].includes(e.Code ?? e.code ?? e.name ?? "");
}

export async function listedPreviews(client: S3Client, bucket: string, path: string) {
  if (!isPhotographJpeg(path)) return [];
  const prefix = variantPrefix(path);
  const result = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1000 }));
  if (result.IsTruncated !== false || result.NextContinuationToken || result.CommonPrefixes?.length
      || (result.KeyCount !== undefined && result.KeyCount !== (result.Contents?.length ?? 0))) {
    throw Error("Incomplete preview inventory.");
  }
  const seen = new Set<string>();
  return (result.Contents ?? []).map(object => {
    if (!object.Key || seen.has(object.Key) || variantOwnerPrefix(object.Key) !== prefix
        || !object.ETag || !/^"[^"\r\n]+"$/.test(object.ETag)) throw Error("Unknown preview object.");
    seen.add(object.Key);
    return { key: object.Key, etag: object.ETag };
  });
}

// Reviewed operations are narrower than the app writer: no repairs or deletes.
type ReviewedPreview = {
  mode: "check" | "create";
  id: string; etag: string; originalHash: string; bytes: number;
  width: number; height: number; previewHash: string; previewBytes: number;
};

// Only called after the catalogue transaction. A retry uses the current
// published bytes, never a still-writable staging URL or a client-supplied hash.
export async function reconcilePreview(
  client: S3Client, bucket: string, path: string, isPublished: () => Promise<boolean>,
  uploaded?: { bytes: Buffer; sha256: string },
  review?: ReviewedPreview,
) {
  if (bucket !== "elliotmairet" || !isPhotographJpeg(path)) throw Error("Invalid preview target.");
  if (review && (uploaded || path !== `uploads/${review.id}.jpg` || !["check", "create"].includes(review.mode))) {
    throw Error("Invalid reviewed preview.");
  }
  const source = { Bucket: bucket, Key: path };
  async function current() {
    if (!await isPublished()) return null;
    return client.send(new HeadObjectCommand(source)).catch(error => {
      if (missingObject(error)) return null;
      throw error;
    });
  }
  const original = await current();
  const checksum = original?.Metadata?.sourcesha256;
  if (!original?.ETag || !/^"[^"\r\n]+"$/.test(original.ETag) || !checksum || !/^[a-f0-9]{64}$/.test(checksum)
      || original.ContentType !== "image/jpeg" || original.ContentEncoding
      || !original.ContentLength || original.ContentLength > MAXIMUM_UPLOAD_BYTES
      || (uploaded && uploaded.sha256 !== checksum)) throw Error("Unverified published JPEG.");
  if (review && (original.ETag !== `"${review.etag}"` || original.ContentLength !== review.bytes
      || checksum !== review.originalHash)) throw Error("Reviewed original changed.");
  let bytes = uploaded?.bytes;
  if (!bytes) {
    const object = await client.send(new GetObjectCommand({ ...source, IfMatch: original.ETag }));
    if (!object.Body || object.ContentLength !== original.ContentLength || object.ETag !== original.ETag
        || object.Metadata?.sourcesha256 !== checksum || object.ContentType !== "image/jpeg" || object.ContentEncoding) {
      throw Error("Unexpected published JPEG.");
    }
    bytes = Buffer.from(await object.Body.transformToByteArray());
  }
  if (bytes.length !== original.ContentLength) throw Error("Original length mismatch.");
  const preview = await socialPreview(bytes, path, checksum);
  if (review && (preview.sha256 !== review.previewHash || preview.bytes.length !== review.previewBytes
      || preview.metadata.sourcewidth !== String(review.width) || preview.metadata.sourceheight !== String(review.height))) {
    throw Error("Reviewed rendition changed.");
  }
  const target = { Bucket: bucket, Key: preview.key };
  async function inspect() {
    const inventory = review ? await listedPreviews(client, bucket, path) : null;
    if (inventory?.some(file => file.key !== preview.key)) throw Error("Unexpected preview version.");
    const object = await client.send(new GetObjectCommand(target)).catch(error => {
      if (missingObject(error)) return null;
      throw error;
    });
    if (inventory && inventory[0]?.etag !== object?.ETag) throw Error("Preview inventory changed.");
    if (!object) return null;
    if (!object.ETag || !/^"[^"\r\n]+"$/.test(object.ETag) || !object.Body) throw Error("Incomplete preview response.");
    if (object.ContentLength !== preview.bytes.length || object.ContentEncoding || object.CacheControl !== "no-cache") {
      if ("destroy" in object.Body) object.Body.destroy();
      else await object.Body.transformToWebStream().cancel();
      return { valid: false, etag: object.ETag };
    }
    const body = Buffer.from(await object.Body.transformToByteArray());
    const valid = await verifyPreview(preview, body, object.ContentType, object.Metadata).then(() => true, () => false);
    return { valid, etag: object.ETag };
  }
  const unchanged = (latest: Awaited<ReturnType<typeof current>>) =>
    latest?.ETag === original.ETag && latest?.Metadata?.sourcesha256 === checksum && latest.ContentType === "image/jpeg"
      && !latest.ContentEncoding && latest.ContentLength === original.ContentLength;
  const previous = await inspect();
  if (!unchanged(await current())) throw Error("Publication changed before preview write.");
  if (previous?.valid) return "valid";
  if (review && previous) throw Error("Existing preview needs separate review.");
  if (review?.mode === "check") return "missing";
  const result = await client.send(new PutObjectCommand({
    ...target, Body: preview.bytes, ContentType: preview.contentType, CacheControl: "no-cache",
    ContentMD5: createHash("md5").update(preview.bytes).digest("base64"),
    Metadata: preview.metadata, ...(previous ? { IfMatch: previous.etag } : { IfNoneMatch: "*" }),
  }));
  const saved = await inspect();
  const latest = await current();
  if (!unchanged(latest)) {
    // Compensate a confirmed withdrawal/replacement, never a failed status
    // lookup. The source-specific key and conditional delete protect successors.
    if (!review && latest?.Metadata?.sourcesha256 !== checksum && result.ETag && saved?.etag === result.ETag) {
      await client.send(new DeleteObjectCommand({ ...target, IfMatch: result.ETag }));
      if (await inspect()) throw Error("Withdrawn preview still present.");
    }
    throw Error("Publication changed during preview write.");
  }
  if (!saved?.valid || saved.etag !== result.ETag) throw Error("Preview read-back failed.");
  return previous ? "repaired" : "created";
}
