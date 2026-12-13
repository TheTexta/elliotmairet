import "server-only";

export function isMediaDeletionEnabled() {
  return process.env.CMS_MEDIA_DELETE_ENABLED === "true";
}
