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

/** Pull a product's images from the storefront catalog (ProductImages + the
 *  product's size chart) so the owner can reuse them for the bot without re-
 *  uploading. Keyed by product NAME. Returns URLs to pre-fill the WA-images form
 *  (owner reviews, then Saves). */
type CatalogImages = { collageUrls: string[]; colourImages: Record<string, string>; sizeChartUrl: string | null };

// Pull one product's storefront images (ProductImages) + size chart by NAME.
// queryRaw: the `url`/`colour` aliases aren't real columns, so .query()'s
// PascalCase remap would blank them — read the raw lowercase keys.
async function fetchCatalogImages(
  db: Awaited<ReturnType<typeof getDb>>,
  name: string
): Promise<CatalogImages> {
  const imgs = await db
    .request()
    .input("name", sql.NVarChar, name)
    .queryRaw(`
      SELECT pi.Url AS url, c.Name AS colour
      FROM ProductImages pi
      JOIN Products p ON p.Id = pi.ProductId
      LEFT JOIN Colors c ON c.Id = pi.ColorId
      WHERE LOWER(p.Name) = LOWER(@name)
      ORDER BY pi.SortOrder
    `);
  const chart = await db
    .request()
    .input("name", sql.NVarChar, name)
    .queryRaw(`SELECT SizeChartUrl AS url FROM Products WHERE LOWER(Name) = LOWER(@name) LIMIT 1`);

  const rows = (imgs.recordset ?? []) as { url: string; colour: string | null }[];
  const http = (u: unknown): u is string => typeof u === "string" && /^https?:\/\//i.test(u);
  const shared: string[] = [];
  const colourImages: Record<string, string> = {};
  for (const r of rows) {
    if (!http(r.url)) continue;
    if (r.colour && r.colour.trim()) {
      if (!colourImages[r.colour.trim()]) colourImages[r.colour.trim()] = r.url; // first per colour
    } else {
      shared.push(r.url);
    }
  }
  // Collage = the "shows every colour" images (ColorId NULL). If the product has
  // none, fall back to the distinct per-colour photos so something sends.
  const collageUrls = (shared.length ? shared : Object.values(colourImages))
    .filter((u, i, a) => a.indexOf(u) === i)
    .slice(0, 10);
  const sizeChartUrl = http(chart.recordset?.[0]?.url) ? (chart.recordset[0].url as string) : null;
  return { collageUrls, colourImages, sizeChartUrl };
}

const isEmptyCatalog = (c: CatalogImages) =>
  !c.collageUrls.length && !Object.keys(c.colourImages).length && !c.sizeChartUrl;

export async function importCatalogImages(product: string): Promise<
  | ({ ok: true } & CatalogImages)
  | { ok: false; error: string }
> {
  await requireAdmin();
  const name = (product ?? "").trim();
  if (!name) return { ok: false, error: "Pick a product." };
  const db = await getDb();
  const r = await fetchCatalogImages(db, name);
  if (isEmptyCatalog(r)) {
    return { ok: false, error: "No catalog images found for this product. Add them in /catalog first." };
  }
  return { ok: true, ...r };
}

/** One-click: pull catalog images into bot media for EVERY product and save.
 *  Merges — it never wipes curated media (keeps existing collages/colour images/
 *  welcome; catalog only fills the gaps). */
export async function importAllCatalogImages(): Promise<
  { ok: true; updated: number; skipped: number } | { ok: false; error: string }
> {
  await requireAdmin();
  const db = await getDb();
  const [catalog, existing] = await Promise.all([getCatalogSummary(), listProductMedia()]);
  const exMap = new Map(existing.map((m) => [m.product.trim().toLowerCase(), m]));
  let updated = 0;
  let skipped = 0;
  for (const c of catalog) {
    const cat = await fetchCatalogImages(db, c.product);
    if (isEmptyCatalog(cat)) {
      skipped++;
      continue;
    }
    const ex = exMap.get(c.product.trim().toLowerCase());
    await saveProductMedia({
      product: c.product,
      // Keep curated collages if already set; else take the catalog's.
      collageUrls: ex?.collageUrls?.length ? ex.collageUrls : cat.collageUrls,
      coloursUrl: ex?.coloursUrl ?? null,
      // Existing per-colour images win over catalog ones.
      colourImages: { ...cat.colourImages, ...(ex?.colourImages ?? {}) },
      sizeChartUrl: ex?.sizeChartUrl ?? cat.sizeChartUrl,
      welcomeText: ex?.welcomeText ?? null,
    });
    updated++;
  }
  return { ok: true, updated, skipped };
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
