"use server";

import { requireAdmin } from "@/lib/adminAuth";
import { getDb } from "@/lib/db";

/*
 * Read-only analytics for the WhatsApp bot. Everything here is plain SELECTs
 * against wa_conversations and wa_pending_orders — no writes, nothing that can
 * affect the live bot. snake_case tables → queryRaw so pg's lowercase keys are
 * preserved (.query() would PascalCase-remap and blank them). Nullable range
 * params are cast (::timestamptz) to avoid the untyped-null 42P08 error.
 */

export type WaBotAnalytics = {
  spanDays: number;
  totals: {
    conversations: number;
    collected: number;
    placed: number;
    rejected: number;
    pending: number;
    paused: number;
    placedRevenue: number;
  };
  series: { label: string; chats: number; orders: number }[];
  topProducts: { product: string; count: number }[];
  topSizes: { size: string; qty: number }[];
  topColours: { colour: string; qty: number }[];
};

const RANGE_DAYS: Record<string, number | null> = { "7d": 7, "30d": 30, "90d": 90, all: null };

const TZ = "Asia/Colombo";
const num = (v: unknown) => Number(v ?? 0);

/** Next calendar day for a 'YYYY-MM-DD' string (UTC math avoids DST drift). */
function nextDay(d: string): string {
  const t = new Date(d + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}
function labelFor(d: string): string {
  return new Date(d + "T00:00:00Z").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export async function getWaBotAnalytics(rangeKey: string): Promise<WaBotAnalytics> {
  await requireAdmin();
  const pool = await getDb();

  const days = rangeKey in RANGE_DAYS ? RANGE_DAYS[rangeKey] : 7;
  const startIso = days ? new Date(Date.now() - days * 86400000).toISOString() : null;

  const convoTotals = await pool
    .request()
    .input("start", startIso)
    .queryRaw(`
      SELECT COUNT(*) AS conversations,
             COUNT(*) FILTER (WHERE COALESCE(paused, false)) AS paused
      FROM wa_conversations
      WHERE (@start::timestamptz IS NULL OR created_at >= @start::timestamptz)
    `);

  const orderTotals = await pool
    .request()
    .input("start", startIso)
    .queryRaw(`
      SELECT COUNT(*) AS collected,
             COUNT(*) FILTER (WHERE status = 'placed')   AS placed,
             COUNT(*) FILTER (WHERE status = 'rejected') AS rejected,
             COUNT(*) FILTER (WHERE status = 'pending')  AS pending,
             COALESCE(SUM(total) FILTER (WHERE status = 'placed'), 0) AS placed_revenue
      FROM wa_pending_orders
      WHERE (@start::timestamptz IS NULL OR created_at >= @start::timestamptz)
    `);

  const chatByDay = await pool
    .request()
    .input("start", startIso)
    .queryRaw(`
      SELECT to_char((created_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS d, COUNT(*) AS n
      FROM wa_conversations
      WHERE (@start::timestamptz IS NULL OR created_at >= @start::timestamptz)
      GROUP BY 1 ORDER BY 1
    `);

  const orderByDay = await pool
    .request()
    .input("start", startIso)
    .queryRaw(`
      SELECT to_char((created_at AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS d, COUNT(*) AS n
      FROM wa_pending_orders
      WHERE (@start::timestamptz IS NULL OR created_at >= @start::timestamptz)
      GROUP BY 1 ORDER BY 1
    `);

  const products = await pool
    .request()
    .input("start", startIso)
    .queryRaw(`
      SELECT product_name AS product, COUNT(*) AS n
      FROM wa_conversations
      WHERE product_name IS NOT NULL
        AND (@start::timestamptz IS NULL OR created_at >= @start::timestamptz)
      GROUP BY product_name ORDER BY n DESC LIMIT 8
    `);

  // Per-line demand from collected orders — size & colour pulled out of items jsonb.
  const lines = await pool
    .request()
    .input("start", startIso)
    .queryRaw(`
      SELECT elem->>'size' AS size, elem->>'colour' AS colour,
             COALESCE(NULLIF(elem->>'qty','')::int, 1) AS qty
      FROM wa_pending_orders, jsonb_array_elements(items) elem
      WHERE (@start::timestamptz IS NULL OR created_at >= @start::timestamptz)
    `);

  // ---- shape it ----
  const ct = convoTotals.recordset?.[0] ?? {};
  const ot = orderTotals.recordset?.[0] ?? {};

  const chatMap = new Map<string, number>(
    (chatByDay.recordset ?? []).map((r: Record<string, unknown>) => [String(r.d), num(r.n)])
  );
  const orderMap = new Map<string, number>(
    (orderByDay.recordset ?? []).map((r: Record<string, unknown>) => [String(r.d), num(r.n)])
  );
  const allDates = [...new Set([...chatMap.keys(), ...orderMap.keys()])].sort();
  const series: WaBotAnalytics["series"] = [];
  if (allDates.length) {
    for (let d = allDates[0]; d <= allDates[allDates.length - 1]; d = nextDay(d)) {
      series.push({ label: labelFor(d), chats: chatMap.get(d) ?? 0, orders: orderMap.get(d) ?? 0 });
    }
  }

  const sizeMap = new Map<string, number>();
  const colourMap = new Map<string, number>();
  for (const r of lines.recordset ?? []) {
    const size = (r.size as string)?.trim();
    const colour = (r.colour as string)?.trim();
    const qty = num(r.qty);
    if (size) sizeMap.set(size, (sizeMap.get(size) ?? 0) + qty);
    if (colour) colourMap.set(colour, (colourMap.get(colour) ?? 0) + qty);
  }
  const topN = (m: Map<string, number>) =>
    [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);

  return {
    spanDays: Math.max(1, series.length || (days ?? 1)),
    totals: {
      conversations: num(ct.conversations),
      collected: num(ot.collected),
      placed: num(ot.placed),
      rejected: num(ot.rejected),
      pending: num(ot.pending),
      paused: num(ct.paused),
      placedRevenue: num(ot.placed_revenue),
    },
    series,
    topProducts: (products.recordset ?? []).map((r: Record<string, unknown>) => ({
      product: String(r.product),
      count: num(r.n),
    })),
    topSizes: topN(sizeMap).map(([size, qty]) => ({ size, qty })),
    topColours: topN(colourMap).map(([colour, qty]) => ({ colour, qty })),
  };
}
