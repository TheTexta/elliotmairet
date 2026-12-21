import { createMediaServer } from "@/lib/dextery-media/dextery-server";
import { isSharedMediaEnabled, sharedMediaConfiguration } from "@/lib/media/config";
import { sharedMediaPath } from "@/lib/media/shared-path";
import { getAdminSession } from "@/lib/supabase/admin";

function errorResponse(status: number, error: string) {
  return Response.json({ error }, {
    status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

async function handle(request: Request) {
  if (!isSharedMediaEnabled()) return errorResponse(404, "Shared media is disabled.");
  if (request.method === "POST" && request.headers.get("origin") !== new URL(request.url).origin) {
    return errorResponse(403, "Shared media changes require a same-origin request.");
  }

  try {
    const session = await getAdminSession();
    if (!session) return errorResponse(401, "Administrator access is required.");

    const config = sharedMediaConfiguration();
    if (!config) return errorResponse(503, "Shared media is not configured.");
    return await createMediaServer(config).proxy(request, sharedMediaPath);
  } catch {
    return errorResponse(503, "Shared media is unavailable. Try again.");
  }
}

export { handle as GET, handle as POST };
