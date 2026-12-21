import { getDb } from "@/lib/db";

/*
 * Per-product WhatsApp bot images, managed from /wa-images. The image files live
 * in Supabase Storage (public bucket, via /api/upload); here we store only their
 * public CDN URLs, so the repo/deployment never fills with image files.
 *
 * Three slots per product:
 *   collageUrls  — the proactive "first send" image(s) (current behaviour).
 *   coloursUrl   — ONE colours image, sent only when the customer ASKS for colours.
 *   sizeChartUrl — the size chart.
 *
 * Products with no row fall back to the hardcoded public/wa images in waReply.ts,
 * so rollout is incremental and nothing breaks. queryRaw keeps snake_case keys.
 */

export type WaProductMedia = {
  product: string;
  collageUrls: string[];
  coloursUrl: string | null;
  sizeChartUrl: string | null;
  updatedAt: string;
};

export type ProductMediaUrls = {
  collageUrls: string[];
  coloursUrl: string | null;
  sizeChartUrl: string | null;
};

function toUrls(r: Record<string, unknown>): ProductMediaUrls {
  const raw = r.collage_urls;
  const collageUrls = Array.isArray(raw)
    ? (raw as unknown[]).map(String)
    : typeof raw === "string"
    ? safeArray(raw)
    : [];
  return {
    collageUrls,
    coloursUrl: (r.colours_url as string) ?? null,
    sizeChartUrl: (r.size_chart_url as string) ?? null,
  };
}

function safeArray(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/* ---- Bot read path (cached) ----
 * A tiny table read on nearly every inbound message, so cache it briefly to
 * spare the Supabase pooler (see memory: don't hammer the live pooler). Writes
 * from the dashboard bust the cache so changes show up within seconds. */
let cache: { at: number; map: Record<string, ProductMediaUrls> } | null = null;
const TTL_MS = 60_000;

/** product(lowercased) → its image URLs, for the bot. Best-effort; {} on error. */
export async function getProductMediaMap(
  force = false
): Promise<Record<string, ProductMediaUrls>> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.map;
  try {
    const pool = await getDb();
    const res = await pool
      .request()
      .queryRaw(`SELECT product, collage_urls, colours_url, size_chart_url FROM wa_product_media`);
    const map: Record<string, ProductMediaUrls> = {};
    for (const r of (res.recordset ?? []) as Record<string, unknown>[]) {
      map[String(r.product).trim().toLowerCase()] = toUrls(r);
    }
    cache = { at: Date.now(), map };
    return map;
  } catch (err) {
    console.error("[waProductMedia] getProductMediaMap failed:", err);
    return cache?.map ?? {};
  }
}

/* ---- Admin read/write path ---- */

export async function listProductMedia(): Promise<WaProductMedia[]> {
  const pool = await getDb();
  const res = await pool
    .request()
    .queryRaw(
      `SELECT product, collage_urls, colours_url, size_chart_url, updated_at
       FROM wa_product_media ORDER BY product`
    );
  return (res.recordset ?? []).map((r: Record<string, unknown>) => ({
    product: r.product as string,
    ...toUrls(r),
    updatedAt: String(r.updated_at),
  }));
}

/** Upsert a product's full image set (null/[] clears a slot). Busts the cache. */
export async function saveProductMedia(input: {
  product: string;
  collageUrls: string[];
  coloursUrl: string | null;
  sizeChartUrl: string | null;
}): Promise<void> {
  const pool = await getDb();
  await pool
    .request()
    .input("product", input.product)
    .input("collages", JSON.stringify(input.collageUrls ?? []))
    .input("colours", input.coloursUrl ?? null)
    .input("chart", input.sizeChartUrl ?? null)
    .query(`
      INSERT INTO wa_product_media (product, collage_urls, colours_url, size_chart_url, updated_at)
      VALUES (@product, @collages::jsonb, @colours, @chart, now())
      ON CONFLICT (product) DO UPDATE SET
        collage_urls   = EXCLUDED.collage_urls,
        colours_url    = EXCLUDED.colours_url,
        size_chart_url = EXCLUDED.size_chart_url,
        updated_at     = now()
    `);
  cache = null; // bust so the bot picks up the change immediately
}
