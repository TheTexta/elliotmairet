import "server-only";

export function isMediaDeletionEnabled() {
  return process.env.CMS_MEDIA_DELETE_ENABLED === "true";
}

export function isSharedMediaEnabled() {
  return process.env.DEXTERY_MEDIA_ENABLED === "true";
}

export function sharedMediaConfiguration() {
  if (!isSharedMediaEnabled()) return null;

  const origin = process.env.DEXTERY_MEDIA_ORIGIN?.trim();
  const token = process.env.DEXTERY_MEDIA_TOKEN?.trim();
  if (!origin || !token || !/^[\x21-\x7e]{1,1024}$/.test(token)) return null;

  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || (origin !== url.origin && origin !== `${url.origin}/`)) return null;
    return { origin: url.origin, token };
  } catch {
    return null;
  }
}
