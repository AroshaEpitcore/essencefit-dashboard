"use server";

import { requireAdmin } from "@/lib/adminAuth";
import {
  listProductMedia,
  saveProductMedia,
  type WaProductMedia,
} from "@/lib/waProductMedia";
import { getCatalogSummary, getColoursByProduct } from "@/lib/waStock";
import { getDb, sql } from "@/lib/db";

/* Admin: per-product images the WhatsApp bot sends.
   - collage images  → the proactive "first send" when a customer engages.
   - single colours image → sent ONLY when the customer asks for colours.
   - size chart → on a size-chart request.
   Products come from the existing catalog; images are uploaded to Supabase
   Storage via /api/upload and only their URLs are stored here. */

export async function getWaImagesData(): Promise<{
  products: string[];
  media: WaProductMedia[];
  colours: Record<string, string[]>; // in-stock colours per product (live DB)
  freeDelivery: Record<string, number | null>; // product → free-delivery qty (null = none)
}> {
  await requireAdmin();
  const [media, catalog, colours] = await Promise.all([
    listProductMedia(),
    getCatalogSummary(),
    getColoursByProduct(),
  ]);
  const freeDelivery: Record<string, number | null> = {};
  for (const c of catalog) freeDelivery[c.product] = c.freeDeliveryQty;
  return { media, products: catalog.map((c) => c.product), colours, freeDelivery };
}

/** Set a product's free-delivery threshold (buy N → free). 0/null = no offer.
 *  Keyed by product NAME (the WA Images page works by name). */
export async function setProductFreeDeliveryQty(
  product: string,
  qty: number | null
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const name = (product ?? "").trim();
  if (!name) return { ok: false, error: "Pick a product." };
  const n = qty && qty > 0 ? Math.floor(qty) : null;
  const db = await getDb();
  await db
    .request()
    .input("name", sql.NVarChar, name)
    .input("qty", sql.Int, n)
    .query(`UPDATE Products SET FreeDeliveryQty=@qty WHERE LOWER(Name)=LOWER(@name)`);
  return { ok: true };
}

export async function saveWaProductMedia(input: {
  product: string;
  collageUrls: string[];
  coloursUrl: string | null;
  colourImages: Record<string, string>;
  sizeChartUrl: string | null;
  welcomeText: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const product = (input.product ?? "").trim();
  if (!product) return { ok: false, error: "Pick a product." };
  // Keep it defensive: only accept http(s) URLs (the uploader returns these).
  const clean = (u: string | null): string | null =>
    u && /^https?:\/\//i.test(u) ? u : null;
  const collageUrls = (input.collageUrls ?? [])
    .map((u) => clean(u))
    .filter((u): u is string => !!u)
    .slice(0, 10); // sanity cap
  const colourImages: Record<string, string> = {};
  for (const [colour, url] of Object.entries(input.colourImages ?? {})) {
    const c = clean(url);
    if (c && colour.trim()) colourImages[colour.trim()] = c;
  }
  const welcomeText = (input.welcomeText ?? "").trim().slice(0, 4000) || null;
  await saveProductMedia({
    product,
    collageUrls,
    coloursUrl: clean(input.coloursUrl),
    colourImages,
    sizeChartUrl: clean(input.sizeChartUrl),
    welcomeText,
  });
  return { ok: true };
}
