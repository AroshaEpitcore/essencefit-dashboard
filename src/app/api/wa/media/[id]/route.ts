import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/lib/adminAuth";

/*
 * Admin-gated proxy for WhatsApp inbound media (images/docs customers send —
 * designs for customization, payment slips). WhatsApp media isn't a public URL:
 * you resolve the media id to a short-lived URL via the Graph API, then fetch
 * the bytes — both calls need the WHATSAPP_TOKEN. So the browser can't load it
 * directly; the admin inbox points <img> here and we stream it through.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || "v21.0";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  // Gate: only a signed-in admin may view customer media.
  const session = await getAdminSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await params;
  const token = process.env.WHATSAPP_TOKEN;
  if (!token || !id || !/^\d+$/.test(id)) {
    return new NextResponse("Not found", { status: 404 });
  }

  try {
    // 1) Resolve the media id → a short-lived download URL.
    const metaRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!metaRes.ok) return new NextResponse("Media lookup failed", { status: 502 });
    const meta = (await metaRes.json()) as { url?: string; mime_type?: string };
    if (!meta.url) return new NextResponse("No media url", { status: 404 });

    // 2) Fetch the actual bytes (also token-protected).
    const binRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` } });
    if (!binRes.ok) return new NextResponse("Media fetch failed", { status: 502 });

    const buf = Buffer.from(await binRes.arrayBuffer());
    const contentType =
      meta.mime_type || binRes.headers.get("content-type") || "application/octet-stream";
    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        // Private: it's customer media behind an admin session; cache briefly.
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (err) {
    console.error("[wa/media] proxy error:", err);
    return new NextResponse("Error", { status: 500 });
  }
}
