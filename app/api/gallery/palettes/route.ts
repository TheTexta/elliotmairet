import { createHash } from "node:crypto";

import { getGallerySnapshot } from "@/lib/photographs/queries";
import { photographUrl } from "@/lib/photographs/storage";
import type { ColourSearchPhotograph } from "@/lib/photographs/find-colour-matches";
import { photographImageAlt } from "@/lib/seo";

export const revalidate = 0;

export async function GET(request: Request) {
  const { photographs, revision } = await getGallerySnapshot();
  const body: ColourSearchPhotograph[] = photographs.flatMap((photograph) =>
    photograph.palette.length
      ? [
          {
            filename: photograph.filename,
            width: photograph.width,
            height: photograph.height,
            year: photograph.year,
            imageUrl: photographUrl(photograph.storagePath),
            alt: photographImageAlt(photograph, "") || undefined,
            palette: photograph.palette.map(
              ({ hex, lightness, axisA, axisB, featureSpace }) => ({
                hex,
                lightness,
                axisA,
                axisB,
                featureSpace,
              }),
            ),
          },
        ]
      : [],
  );

  const json = JSON.stringify(body);
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  if (revision !== null) {
    const etag = `"${createHash("sha256").update(json).digest("base64url")}"`;
    headers.set("ETag", etag);
    const condition = request.headers.get("if-none-match");
    if (condition === "*" || condition?.split(",").some(tag => tag.trim().replace(/^W\//, "") === etag)) {
      return new Response(null, { status: 304, headers });
    }
  }
  headers.set("Content-Type", "application/json");
  return new Response(json, { headers });
}
