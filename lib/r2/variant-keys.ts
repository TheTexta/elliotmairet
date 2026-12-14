import { createHash } from "node:crypto";

export const imageVariantWidths = [128, 320, 640, 1200, 2048, 3200, 5120] as const;
export const variantRoot = "__image-variants/v1/";
export const isPhotographJpeg = (key: string) => /^(?:uploads\/)?[^/\\\0]+\.jpe?g$/i.test(key);
export const sha256 = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");

export function variantPrefix(key: string) {
  if (!isPhotographJpeg(key)) throw Error("Expected a published photograph JPEG.");
  return `${variantRoot}${sha256(key)}/`;
}

export function variantOwnerPrefix(path: string) {
  const match = /^__image-variants\/v1\/([a-f0-9]{64})\/[a-f0-9]{64}\/([1-9]\d*)\.jpg$/.exec(path);
  return match && imageVariantWidths.some(width => String(width) === match[2])
    ? `${variantRoot}${match[1]}/` : null;
}
