import "server-only";

import { createHash } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { imageDeliverySourceKey } from "./image-source";
import { safeMediaPath, type MediaItem, type MediaObject, type MediaR2Scopes } from "@/lib/media/inventory";

import { parseR2Configuration, type R2Configuration } from "./config";
import {
  parseStagedPhotographObjectKey,
  PUBLISHED_OBJECT_CACHE_CONTROL,
} from "./objects";

const signedUploadLifetimeSeconds = 2 * 60 * 60;

let client: S3Client | undefined;

function configuration() {
  return parseR2Configuration(process.env);
}

function r2Client() {
  if (!client) {
    client = createR2Client(configuration());
  }

  return client;
}

function createR2Client(config: R2Configuration, maxAttempts?: number) {
  return new S3Client({
    region: "auto", endpoint: config.endpoint, maxAttempts,
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
}

function mediaR2Scope(config: R2Configuration, store: keyof MediaR2Scopes) {
  const bucket = store === "r2-staging" ? config.stagingBucket : config.publishedBucket;
  // Bind even an empty reviewed manifest to its actual account endpoint/bucket.
  return createHash("sha256").update(JSON.stringify({ endpoint: config.endpoint, bucket, store })).digest("hex");
}

function copySource(bucket: string, key: string) {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `${encodeURIComponent(bucket)}/${encodedKey}`;
}

export async function createStagedUploadUrl(
  key: string,
  contentType: string,
  contentLength: number,
) {
  const config = configuration();
  const command = new PutObjectCommand({
    Bucket: config.stagingBucket,
    Key: key,
    ContentType: contentType,
    ContentLength: contentLength,
  });

  return getSignedUrl(r2Client(), command, { expiresIn: signedUploadLifetimeSeconds });
}

export async function downloadStagedObject(key: string, maximumBytes: number) {
  const config = configuration();
  const object = await r2Client().send(new GetObjectCommand({
    Bucket: config.stagingBucket,
    Key: key,
  }));

  if (!object.Body) {
    throw new Error("The staged R2 object has no body.");
  }

  if (object.ContentLength === undefined || object.ContentLength > maximumBytes) {
    throw new Error("The staged R2 object is too large.");
  }

  if (!object.ETag) {
    throw new Error("The staged R2 object has no entity tag.");
  }

  return {
    bytes: Buffer.from(await object.Body.transformToByteArray()),
    contentLength: object.ContentLength,
    contentType: object.ContentType,
    etag: object.ETag,
  };
}

function etagMetadataValue(etag: string) {
  return etag.replace(/^"|"$/g, "");
}

async function publishedObjectMatchesSource(
  key: string,
  sourceEtag: string,
  sourceLength: number,
  sourceSha256: string,
  deliveryKey?: string,
) {
  const config = configuration();

  try {
    const object = await r2Client().send(new HeadObjectCommand({
      Bucket: config.publishedBucket,
      Key: key,
    }));

    return (
      object.ContentLength === sourceLength
      && object.Metadata?.sourceetag === etagMetadataValue(sourceEtag)
      && object.Metadata?.sourcesha256 === sourceSha256
      && (!deliveryKey || object.Metadata?.["cf-image-source"] === deliveryKey)
    );
  } catch (error) {
    if (
      typeof error === "object"
      && error !== null
      && "$metadata" in error
      && (error.$metadata as { httpStatusCode?: number }).httpStatusCode === 404
    ) {
      return false;
    }

    throw error;
  }
}

export async function copyStagedObjectToPublished(
  stagedKey: string,
  publishedKey: string,
  contentType: string,
  sourceEtag: string,
  sourceLength: number,
  sourceSha256: string,
  deliverySource?: Buffer,
) {
  const config = configuration();
  const deliveryKey = deliverySource ? imageDeliverySourceKey(publishedKey) : undefined;

  if (deliverySource && deliveryKey) {
    await r2Client().send(new PutObjectCommand({
      Bucket: config.publishedBucket, Key: deliveryKey, Body: deliverySource,
      ContentType: "image/webp", CacheControl: PUBLISHED_OBJECT_CACHE_CONTROL,
      Metadata: { sourcesha256: sourceSha256 },
    }));
  }

  if (
    await publishedObjectMatchesSource(
      publishedKey,
      sourceEtag,
      sourceLength,
      sourceSha256,
      deliveryKey,
    )
  ) {
    return;
  }

  try {
    await r2Client().send(new CopyObjectCommand({
      Bucket: config.publishedBucket,
      Key: publishedKey,
      CopySource: copySource(config.stagingBucket, stagedKey),
      CopySourceIfMatch: sourceEtag,
      IfNoneMatch: "*",
      CacheControl: PUBLISHED_OBJECT_CACHE_CONTROL,
      ContentType: contentType,
      Metadata: {
        sourceetag: etagMetadataValue(sourceEtag),
        sourcesha256: sourceSha256,
        ...(deliveryKey ? { "cf-image-source": deliveryKey } : {}),
      },
      MetadataDirective: "REPLACE",
    }));
  } catch (error) {
    if (
      await publishedObjectMatchesSource(
        publishedKey,
        sourceEtag,
        sourceLength,
        sourceSha256,
        deliveryKey,
      )
    ) {
      return;
    }

    throw error;
  }
}

export async function deleteStagedObject(key: string) {
  const config = configuration();

  await r2Client().send(new DeleteObjectCommand({
    Bucket: config.stagingBucket,
    Key: key,
  }));
}

export async function deletePublishedObject(key: string) {
  const config = configuration();

  // The existing cleanup job covers both objects, including retries after partial failure.
  await r2Client().send(new DeleteObjectCommand({
    Bucket: config.publishedBucket,
    Key: imageDeliverySourceKey(key),
  }));

  await r2Client().send(new DeleteObjectCommand({
    Bucket: config.publishedBucket,
    Key: key,
  }));
}

export async function deleteR2ObjectForCleanup(key: string) {
  if (parseStagedPhotographObjectKey(key)) {
    return deleteStagedObject(key);
  }

  return deletePublishedObject(key);
}

export async function listMediaR2Inventory(): Promise<{ objects: MediaObject[]; scopes: MediaR2Scopes }> {
  const config = configuration();
  // Never use a cached client constructed for a different configured account.
  const mediaClient = createR2Client(config, 1);
  try {
    const inventories = await Promise.all([
      { bucket: config.publishedBucket, store: "r2-published" as const },
      { bucket: config.stagingBucket, store: "r2-staging" as const },
    ].map(async ({ bucket, store }) => {
      const objects: MediaObject[] = [];
      const tokens = new Set<string>();
      let token: string | undefined;
      for (let page = 0; page < 100; page++) {
        const result = await mediaClient.send(new ListObjectsV2Command({
          Bucket: bucket, MaxKeys: 1000, ContinuationToken: token,
        }));
        for (const object of result.Contents ?? []) {
          objects.push({
            store, path: object.Key ?? "", bytes: object.Size ?? NaN,
            modified: object.LastModified?.toISOString() ?? "", version: object.ETag ?? "",
          });
        }
        if (objects.length > 10_000) throw Error("Media listing limit reached.");
        if (result.IsTruncated === false) return objects;
        if (result.IsTruncated !== true) throw Error("Incomplete media listing.");
        token = result.NextContinuationToken;
        if (!token || tokens.has(token)) throw Error("Incomplete media listing.");
        tokens.add(token);
      }
      throw Error("Media listing limit reached.");
    }));
    return {
      objects: inventories.flat(),
      scopes: { "r2-published": mediaR2Scope(config, "r2-published"), "r2-staging": mediaR2Scope(config, "r2-staging") },
    };
  } finally {
    mediaClient.destroy();
  }
}

// Server-only Media path. This is deliberately not an option on the callable
// maintenance action: its manifest comes only from the revalidated Media item.
export async function deleteReviewedR2Media(item: MediaItem) {
  const config = configuration();
  const staged = Boolean(parseStagedPhotographObjectKey(item.path));
  if (item.status !== "unused" || !safeMediaPath(item.path) || item.job?.storage_provider !== "r2"
    || item.job.storage_path !== item.path || item.store !== (staged ? "r2-staging" : "r2-published")
    || item.r2Scope !== mediaR2Scope(config, item.store)) throw Error("Media storage target could not be verified.");
  const store = item.store;
  const bucket = staged ? config.stagingBucket : config.publishedBucket;
  const paths = staged ? [item.path] : [imageDeliverySourceKey(item.path), item.path];
  const reviewed = new Map(item.files.map(file => [file.path, file]));
  if (reviewed.size !== item.files.length || item.files.some(file => file.store !== store || !paths.includes(file.path)
    || !/^"[^"\r\n]{1,512}"$/.test(file.version))) throw Error("Media file manifest could not be verified.");
  const mediaClient = createR2Client(config, 1);
  function checkTarget() {
    if (item.r2Scope !== mediaR2Scope(configuration(), store)) throw Error("Media storage target changed.");
  }
  async function head(path: string) {
    checkTarget();
    try {
      return await mediaClient.send(new HeadObjectCommand({ Bucket: bucket, Key: path }));
    } catch (error) {
      if (typeof error === "object" && error !== null && "$metadata" in error) {
        const kind = ("Code" in error ? error.Code : undefined)
          ?? ("code" in error ? error.code : undefined)
          ?? ("name" in error ? error.name : null);
        if ((error.$metadata as { httpStatusCode?: number }).httpStatusCode === 404
          && (kind === "NotFound" || kind === "NoSuchKey")) return null;
      }
      throw error; // Access/transport errors are not proof of absence.
    }
  }
  function matches(current: Awaited<ReturnType<typeof head>>, file: MediaObject) {
    return current !== null && current.ETag === file.version && current.ContentLength === file.bytes
      && current.LastModified?.toISOString() === file.modified;
  }
  try {
    // Check the whole expected key set before any removal, including keys absent
    // at review. A newly appearing derivative/original is never swept up.
    const current = await Promise.all(paths.map(head));
    if (paths.some((path, index) => {
      const file = reviewed.get(path);
      return file ? !matches(current[index], file) : current[index] !== null;
    })) throw Error("Media file manifest changed.");
    for (const path of paths) {
      const file = reviewed.get(path);
      if (!file) continue; // Never issue DELETE for a key absent from the review.
      if (!matches(await head(path), file)) throw Error("Media file changed before removal.");
      checkTarget();
      await mediaClient.send(new DeleteObjectCommand({ Bucket: bucket, Key: path, IfMatch: file.version }));
    }
    if ((await Promise.all(paths.map(head))).some(object => object !== null)) {
      throw Error("Media file absence could not be verified.");
    }
    checkTarget();
  } finally {
    mediaClient.destroy();
  }
}
