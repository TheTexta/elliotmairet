import sharp from "sharp";
import { MAXIMUM_INPUT_PIXELS, MAXIMUM_UPLOAD_BYTES } from "../photographs/config.ts";
import { imageVariantWidths, sha256, variantPrefix } from "./variant-keys.ts";

// Published JPEG fallback contract with dextery-assets. Changing the recipe
// requires a new prefix, so an earlier release can still use its own bytes.
export async function* createImageVariants(original: Buffer, key: string, expectedSha256: string, allWidths = false) {
  const prefix = variantPrefix(key);
  if (original.length > MAXIMUM_UPLOAD_BYTES) throw Error("Original too large.");
  const sourcesha256 = sha256(original);
  if (sourcesha256 !== expectedSha256) throw new Error("Original checksum mismatch.");
  const input = sharp(original, { limitInputPixels: MAXIMUM_INPUT_PIXELS, failOn: "warning" });
  const metadata = await input.metadata();
  if (metadata.format !== "jpeg") throw new Error("Unexpected original format.");
  const { width, height } = metadata.autoOrient;
  for (const size of allWidths ? imageVariantWidths : [1200]) {
    const outputWidth = Math.min(size, width);
    // Match the existing 1200px social contract, including truncated heights.
    const outputHeight = Math.max(1, Math.floor(height * outputWidth / width));
    const { data: bytes, info } = await input.clone().rotate()
      .resize(outputWidth, outputHeight, { fit: "fill", withoutEnlargement: true })
      .jpeg({ quality: 86, progressive: true, chromaSubsampling: "4:4:4" })
      .toBuffer({ resolveWithObject: true });
    if (bytes.length > 16 * 1024 * 1024 || info.format !== "jpeg" || info.width !== outputWidth || info.height !== outputHeight) {
      throw new Error("Unexpected derivative dimensions or format.");
    }
    // Force a pixel decode rather than merely parsing the JPEG headers.
    await sharp(bytes, { limitInputPixels: MAXIMUM_INPUT_PIXELS, failOn: "warning" }).resize(1, 1).raw().toBuffer();
    const variantsha256 = sha256(bytes);
    yield {
      key: `${prefix}${sourcesha256}/${size}.jpg`,
      contentType: "image/jpeg",
      metadata: { sourcesha256, sourcewidth: String(width), sourceheight: String(height), variantwidth: String(size), variantsha256 },
      sha256: variantsha256,
      width: outputWidth, height: outputHeight, bytes,
    };
  }
}

export async function socialPreview(original: Buffer, key: string, expectedSha256: string) {
  const result = await createImageVariants(original, key, expectedSha256).next();
  if (result.done) throw Error("Preview generation failed.");
  return result.value;
}

export type Preview = Awaited<ReturnType<typeof socialPreview>>;

export async function verifyPreview(expected: Preview, bytes: Buffer, contentType?: string, metadata?: Record<string, string>) {
  if (contentType !== expected.contentType || sha256(bytes) !== expected.sha256
    || Object.entries(expected.metadata).some(([key, value]) => metadata?.[key] !== value)) {
    throw Error("Preview checksum or metadata mismatch.");
  }
  const image = sharp(bytes, { limitInputPixels: MAXIMUM_INPUT_PIXELS, failOn: "warning" });
  const info = await image.metadata();
  if (info.format !== "jpeg" || info.orientation || info.width !== expected.width || info.height !== expected.height) {
    throw Error("Preview dimensions or format mismatch.");
  }
  await image.resize(1, 1).raw().toBuffer();
}
