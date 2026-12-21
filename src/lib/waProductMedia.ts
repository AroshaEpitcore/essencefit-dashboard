import { getDb } from "@/lib/db";

/*
 * Per-product WhatsApp bot images, managed from /wa-images. The image files live
 * in Supabase Storage (public bucket, via /api/upload); here we store only their
 * public CDN URLs, so the repo/deployment never fills with image files.
 *
 * Slots per product:
 *   collageUrls   — the proactive "first send" image(s) (current behaviour).
 *   coloursUrl    — ONE colours image, sent on a GENERAL colours ask.
 *   colourImages  — one image PER colour ({"Black": url, …}); sent when the
 *                   customer asks to see a SPECIFIC colour ("black eke photo ekak").
 *   sizeChartUrl  — the size chart.
 *
 * Products with no row fall back to the hardcoded public/wa images in waReply.ts,
 * so rollout is incremental and nothing breaks. queryRaw keeps snake_case keys.
 */

export type WaProductMedia = {
  product: string;
  collageUrls: string[];
  coloursUrl: string | null;
  colourImages: Record<string, string>;
  sizeChartUrl: string | null;
  welcomeText: string | null;
  updatedAt: string;
};

export type ProductMediaUrls = {
  collageUrls: string[];
  coloursUrl: string | null;
  colourImages: Record<string, string>;
  sizeChartUrl: string | null;
  welcomeText: string | null;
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
    colourImages: toStringMap(r.colour_images),
    sizeChartUrl: (r.size_chart_url as string) ?? null,
    welcomeText: (r.welcome_text as string) ?? null,
  };
}

function toStringMap(raw: unknown): Record<string, string> {
  const obj =
    raw && typeof raw === "object"
      ? (raw as Record<string, unknown>)
      : typeof raw === "string"
      ? safeObject(raw)
      : {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) if (typeof v === "string" && v) out[k] = v;
  return out;
}

function safeObject(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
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
      .queryRaw(
        `SELECT product, collage_urls, colours_url, colour_images, size_chart_url, welcome_text FROM wa_product_media`
      );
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
      `SELECT product, collage_urls, colours_url, colour_images, size_chart_url, welcome_text, updated_at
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
  colourImages: Record<string, string>;
  sizeChartUrl: string | null;
  welcomeText: string | null;
}): Promise<void> {
  const pool = await getDb();
  await pool
    .request()
    .input("product", input.product)
    .input("collages", JSON.stringify(input.collageUrls ?? []))
    .input("colours", input.coloursUrl ?? null)
    .input("colourimages", JSON.stringify(input.colourImages ?? {}))
    .input("chart", input.sizeChartUrl ?? null)
    .input("welcome", input.welcomeText ?? null)
    .query(`
      INSERT INTO wa_product_media
        (product, collage_urls, colours_url, colour_images, size_chart_url, welcome_text, updated_at)
      VALUES (@product, @collages::jsonb, @colours, @colourimages::jsonb, @chart, @welcome, now())
      ON CONFLICT (product) DO UPDATE SET
        collage_urls   = EXCLUDED.collage_urls,
        colours_url    = EXCLUDED.colours_url,
        colour_images  = EXCLUDED.colour_images,
        size_chart_url = EXCLUDED.size_chart_url,
        welcome_text   = EXCLUDED.welcome_text,
        updated_at     = now()
    `);
  cache = null; // bust so the bot picks up the change immediately
}
