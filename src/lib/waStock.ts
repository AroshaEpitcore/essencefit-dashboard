import { getDb } from "@/lib/db";
import { expandSizeAliases, type ProductStock } from "@/lib/waReply";

/*
 * Stock queries shared by the admin WhatsApp page (behind requireAdmin) and the
 * WhatsApp bot webhook (behind a server secret / Meta signature — NO admin
 * session). Keep this module free of requireAdmin so the webhook can call it.
 *
 * Pure (DB-free) helpers — parseSize, formatStockReply, expandSizeAliases — live
 * in waReply.ts so they're unit-testable without a DB or path-alias resolver.
 *
 * Numbers here mirror exactly what the admin page shows (raw ProductVariants.Qty),
 * so the bot never contradicts what the owner sees.
 */

export type { ProductStock } from "@/lib/waReply";

export type SizeWithColors = {
  size: string;
  colors: { name: string; qty: number }[];
};

/** All sizes (with their in-stock colors) for one category. */
export async function getSizesWithColorsForCategory(
  categoryId: string
): Promise<SizeWithColors[]> {
  if (!categoryId) return [];
  const pool = await getDb();

  const res = await pool
    .request()
    .input("catId", categoryId)
    .query(`
      SELECT
        s.Id   AS SizeId,
        s.Name AS Size,
        c.Name AS Color,
        SUM(v.Qty) AS Qty
      FROM ProductVariants v
      INNER JOIN Products p ON p.Id = v.ProductId
      INNER JOIN Sizes  s ON s.Id = v.SizeId
      INNER JOIN Colors c ON c.Id = v.ColorId
      WHERE p.CategoryId = @catId
        AND v.Qty > 0
      GROUP BY s.Id, s.Name, c.Name
      HAVING SUM(v.Qty) > 0
      ORDER BY s.Name, c.Name
    `);

  const sizeMap = new Map<string, SizeWithColors>();
  for (const row of res.recordset ?? []) {
    const sizeId = row.SizeId;
    if (!sizeMap.has(sizeId)) {
      sizeMap.set(sizeId, { size: row.Size, colors: [] });
    }
    sizeMap.get(sizeId)!.colors.push({
      name: row.Color,
      qty: Number(row.Qty ?? 0),
    });
  }
  return Array.from(sizeMap.values());
}

/**
 * Full live stock for one product (all sizes × colours), as promptable lines
 * like "30: Beige(1), Black(3), Navy(1)". Fed to the AI whenever we know which
 * product the customer is on, so it always has real numbers and never has to
 * guess or walk back figures it already gave. Empty string if none/unknown.
 */
export async function getProductStockText(productName: string): Promise<string> {
  const name = productName.trim();
  if (!name) return "";
  const pool = await getDb();
  const res = await pool
    .request()
    .input("product", name)
    .query(`
      SELECT s.Name AS Size, c.Name AS Color, SUM(v.Qty) AS Qty,
             MAX(COALESCE(v.SellingPrice, p.SellingPrice, 0)) AS Price,
             MAX(COALESCE(p.FreeDeliveryQty, 0)) AS FreeDeliveryQty
      FROM ProductVariants v
      INNER JOIN Products p ON p.Id = v.ProductId
      INNER JOIN Sizes  s ON s.Id = v.SizeId
      INNER JOIN Colors c ON c.Id = v.ColorId
      WHERE LOWER(p.Name) = LOWER(@product)
        AND v.Qty > 0
      GROUP BY s.Name, c.Name
      HAVING SUM(v.Qty) > 0
      ORDER BY s.Name, c.Name
    `);

  // Per size: the real selling price (sizes can differ — e.g. Corduroy 38/40 cost
  // more than 28–36) plus the in-stock colours. Feeding the real price per size in
  // means the bot quotes correctly instead of a single hardcoded figure.
  const bySize = new Map<string, { price: number; colors: string[] }>();
  let freeQty = 0;
  for (const row of res.recordset ?? []) {
    freeQty = Math.max(freeQty, Number(row.FreeDeliveryQty ?? 0));
    const size = row.Size as string;
    if (!bySize.has(size)) bySize.set(size, { price: Number(row.Price ?? 0), colors: [] });
    const entry = bySize.get(size)!;
    entry.price = Math.max(entry.price, Number(row.Price ?? 0));
    // Mark low stock (≤5) with ⚡ so the bot shows a scarcity nudge on that colour.
    const q = Number(row.Qty ?? 0);
    entry.colors.push(`${row.Color}(${q})${q <= 5 ? " ⚡" : ""}`);
  }
  // Tag a size that has only ONE colour left so the bot can add a limited-stock
  // trust notice after that size's list (internal tag — never shown to customers).
  const sizeLines = Array.from(bySize.entries())
    .map(
      ([size, { price, colors }]) =>
        `${size} (Rs. ${price}): ${colors.join(", ")}${colors.length === 1 ? " [LIMITED-1-COLOUR]" : ""}`
    )
    .join("\n");
  // Per-product free-delivery offer (null = none) so the bot quotes it right.
  const freeLine = freeQty > 0
    ? `\nFREE DELIVERY: buy ${freeQty}+ of this product → free delivery (fewer = paid).`
    : `\nFREE DELIVERY: none for this product (delivery is paid).`;
  return sizeLines + freeLine;
}

/**
 * Live availability for specific colours of one product + size. Returns one row
 * per requested colour (qty 0 if that colour/size is sold out or doesn't exist),
 * so the bot can deterministically tell a customer which of the colours they
 * named are in stock — without relying on the AI.
 */
export async function getColourAvailability(
  product: string,
  size: string,
  colours: string[]
): Promise<{ colour: string; qty: number }[]> {
  if (!colours.length) return [];
  const pool = await getDb();
  // Fetch EVERY colour's qty for this product+size, then match the requested
  // colours TOLERANTLY in JS. The customer's colour word rarely equals the DB
  // colour name exactly: they say "brown" but the product stocks "Brown" OR
  // "Dark Brown"; "ash" but the colour is "Ash - Dark gray". An EXACT name match
  // (the old `c.Name = ANY(@colours)`) returned qty 0 for all of these → the bot
  // falsely said "iwarai" on in-stock colours. Matching case-insensitively with a
  // substring test (either direction) resolves the customer's word to the
  // product's REAL colours — and makes any NEWLY-ADDED product's colours work
  // automatically, with no static map to update.
  //
  // queryRaw (lowercase keys): the `colour` alias has no real DB column, so the
  // PascalCase remap of .query() would blank it (no COLUMN_CASE entry) and every
  // qty would read undefined. Keep the raw lowercase keys and read them directly.
  const res = await pool
    .request()
    .input("product", product.trim())
    .input("size", size.trim())
    .queryRaw(`
      SELECT c.Name AS colour, COALESCE(SUM(v.Qty), 0) AS qty
      FROM Colors c
      JOIN ProductVariants v ON v.ColorId = c.Id
      WHERE v.ProductId = (SELECT Id FROM Products WHERE LOWER(Name) = LOWER(@product) LIMIT 1)
        AND v.SizeId   = (SELECT Id FROM Sizes    WHERE LOWER(Name) = LOWER(@size)    LIMIT 1)
      GROUP BY c.Name
    `);
  const rows = (res.recordset ?? []) as { colour: string; qty: unknown }[];
  const norm = (s: string) => s.trim().toLowerCase();
  return colours.map((req) => {
    const r = norm(req);
    let qty = 0;
    for (const row of rows) {
      const name = norm(String(row.colour));
      // exact, or one name contains the other ("brown" ↔ "Dark Brown",
      // "ash" ↔ "Ash - Dark gray", "navy" ↔ "Navy Blue").
      if (name === r || name.includes(r) || r.includes(name)) qty += Number(row.qty ?? 0);
    }
    return { colour: req, qty };
  });
}

/**
 * Distinct IN-STOCK colour names for every product (Qty > 0), as
 * { productName: ["Black","Navy",…] }. Used by the admin /wa-images page so the
 * owner can see which colours each product actually has when preparing the
 * single colours image. queryRaw + lowercase aliases keeps the keys intact
 * (the .query() PascalCase remap would blank a non-column alias — see memory).
 */
export async function getColoursByProduct(): Promise<Record<string, string[]>> {
  const pool = await getDb();
  const res = await pool.request().queryRaw(`
    SELECT p.Name AS product, c.Name AS color
    FROM ProductVariants v
    INNER JOIN Products p ON p.Id = v.ProductId
    INNER JOIN Colors   c ON c.Id = v.ColorId
    WHERE v.Qty > 0
    GROUP BY p.Name, c.Name
    HAVING SUM(v.Qty) > 0
    ORDER BY p.Name, c.Name
  `);
  const map: Record<string, string[]> = {};
  for (const r of (res.recordset ?? []) as Record<string, unknown>[]) {
    const product = String(r.product);
    (map[product] ??= []).push(String(r.color));
  }
  return map;
}

export type CatalogItem = {
  product: string;
  category: string;
  price: number;
  sizes: string;
  freeDeliveryQty: number | null; // buy N of this product → free delivery (null = no offer)
};

/**
 * Compact in-stock catalog — product, category, PRICE and sizes — fed to the AI
 * so it quotes the right price per product and can offer other items.
 */
export async function getCatalogSummary(): Promise<CatalogItem[]> {
  const pool = await getDb();
  const res = await pool.request().query(`
    SELECT
      p.Name   AS Product,
      cat.Name AS Category,
      MAX(COALESCE(p.SellingPrice, 0)) AS Price,
      MAX(COALESCE(p.FreeDeliveryQty, 0)) AS FreeDeliveryQty,
      string_agg(DISTINCT s.Name, ', ' ORDER BY s.Name) AS Sizes
    FROM ProductVariants v
    INNER JOIN Products   p   ON p.Id  = v.ProductId
    INNER JOIN Sizes      s   ON s.Id  = v.SizeId
    INNER JOIN Categories cat ON cat.Id = p.CategoryId
    WHERE v.Qty > 0
    GROUP BY p.Name, cat.Name
    ORDER BY cat.Name, p.Name
  `);
  return (res.recordset ?? []).map((r) => ({
    product: r.Product,
    category: r.Category,
    price: Number(r.Price ?? 0),
    sizes: r.Sizes ?? "",
    freeDeliveryQty: Number(r.FreeDeliveryQty ?? 0) || null,
  }));
}

export type ResolvedVariant = {
  variantId: string;
  product: string;
  size: string;
  colour: string;
  sellingPrice: number;
  inStock: number;
  freeDeliveryQty: number | null; // buy N of this product → free delivery
};

/**
 * Resolves a variant from product + size + colour NAMES (case-insensitive) to
 * its id, real selling price, and available stock. Used to place a bot-collected
 * order and to validate the colour actually exists. Null if not found.
 */
export async function resolveVariant(
  product: string,
  size: string,
  colour: string
): Promise<ResolvedVariant | null> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("product", product.trim())
    .input("size", size.trim())
    .input("colour", colour.trim())
    .query(`
      SELECT v.Id AS VariantId, p.Name AS Product, s.Name AS Size, c.Name AS Colour,
             COALESCE(dbo.fn_available_qty(v.Id), 0) AS InStock,
             COALESCE(v.SellingPrice, p.SellingPrice, 0) AS SellingPrice,
             COALESCE(p.FreeDeliveryQty, 0) AS FreeDeliveryQty
      FROM ProductVariants v
      JOIN Products p ON p.Id = v.ProductId
      JOIN Sizes    s ON s.Id = v.SizeId
      JOIN Colors   c ON c.Id = v.ColorId
      WHERE LOWER(p.Name) = LOWER(@product)
        AND LOWER(s.Name) = LOWER(@size)
        AND LOWER(c.Name) = LOWER(@colour)
      LIMIT 1
    `);
  const r = (res.recordset ?? [])[0];
  if (!r) return null;
  return {
    variantId: r.VariantId,
    product: r.Product,
    size: r.Size,
    colour: r.Colour,
    sellingPrice: Number(r.SellingPrice ?? 0),
    inStock: Number(r.InStock ?? 0),
    freeDeliveryQty: Number(r.FreeDeliveryQty ?? 0) || null,
  };
}

/**
 * What's in stock for one size (by size NAME, e.g. "32" or "L"/"Large"), grouped
 * by product. Used by the bot to answer "32" with live colours + quantities.
 */
export async function getStockBySize(sizeName: string): Promise<ProductStock[]> {
  const candidates = expandSizeAliases(sizeName);
  if (candidates.length === 0) return [];
  const pool = await getDb();

  const res = await pool
    .request()
    .input("sizes", candidates)
    .query(`
      SELECT
        p.Name   AS Product,
        cat.Name AS Category,
        c.Name   AS Color,
        SUM(v.Qty) AS Qty
      FROM ProductVariants v
      INNER JOIN Products   p   ON p.Id  = v.ProductId
      INNER JOIN Sizes      s   ON s.Id  = v.SizeId
      INNER JOIN Colors     c   ON c.Id  = v.ColorId
      INNER JOIN Categories cat ON cat.Id = p.CategoryId
      WHERE LOWER(s.Name) = ANY(@sizes)
        AND v.Qty > 0
      GROUP BY p.Name, cat.Name, c.Name
      HAVING SUM(v.Qty) > 0
      ORDER BY p.Name, c.Name
    `);

  const productMap = new Map<string, ProductStock>();
  for (const row of res.recordset ?? []) {
    const key = row.Product as string;
    if (!productMap.has(key)) {
      productMap.set(key, { product: row.Product, category: row.Category, colors: [] });
    }
    productMap.get(key)!.colors.push({
      name: row.Color,
      qty: Number(row.Qty ?? 0),
    });
  }
  return Array.from(productMap.values());
}
