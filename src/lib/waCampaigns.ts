import { getDb } from "@/lib/db";

/*
 * Ad campaigns for the WhatsApp bot: which product's ad is running today / this
 * week / a date range. The bot uses the currently-active campaign product as its
 * DEFAULT when a customer gives no other signal (no Click-to-WhatsApp referral,
 * no product mentioned, no prior context). Active = the current Sri Lanka date
 * is within [starts_on, ends_on]. queryRaw keeps the snake_case keys intact.
 */

export type WaCampaign = {
  id: string;
  product: string;
  startsOn: string; // YYYY-MM-DD
  endsOn: string; // YYYY-MM-DD
  note: string | null;
  active: boolean; // running today
  createdAt: string;
};

/** Current calendar date in Sri Lanka (UTC+5:30), as YYYY-MM-DD. */
function slToday(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Product names whose ad is running right now, newest campaign first. */
export async function getActiveCampaignProducts(): Promise<string[]> {
  try {
    const pool = await getDb();
    const res = await pool
      .request()
      .input("today", slToday())
      .queryRaw(`
        SELECT product FROM wa_campaigns
        WHERE @today::date BETWEEN starts_on AND ends_on
        ORDER BY starts_on DESC, created_at DESC
      `);
    return (res.recordset ?? []).map((r: Record<string, unknown>) => r.product as string);
  } catch (err) {
    console.error("[waCampaigns] getActiveCampaignProducts failed:", err);
    return [];
  }
}

function mapRow(r: Record<string, unknown>): WaCampaign {
  return {
    id: r.id as string,
    product: r.product as string,
    startsOn: r.starts_on as string,
    endsOn: r.ends_on as string,
    note: (r.note as string) ?? null,
    active: !!r.active,
    createdAt: String(r.created_at),
  };
}

export async function listCampaigns(): Promise<WaCampaign[]> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("today", slToday())
    .queryRaw(`
      SELECT id, product,
             to_char(starts_on, 'YYYY-MM-DD') AS starts_on,
             to_char(ends_on, 'YYYY-MM-DD')   AS ends_on,
             note, created_at,
             (@today::date BETWEEN starts_on AND ends_on) AS active
      FROM wa_campaigns
      ORDER BY (@today::date BETWEEN starts_on AND ends_on) DESC, ends_on DESC, created_at DESC
      LIMIT 100
    `);
  return (res.recordset ?? []).map(mapRow);
}

export async function addCampaign(input: {
  product: string;
  startsOn: string;
  endsOn: string;
  note?: string | null;
}): Promise<void> {
  const pool = await getDb();
  await pool
    .request()
    .input("product", input.product)
    .input("startsOn", input.startsOn)
    .input("endsOn", input.endsOn)
    .input("note", input.note ?? null)
    .query(`
      INSERT INTO wa_campaigns (product, starts_on, ends_on, note)
      VALUES (@product, @startsOn::date, @endsOn::date, @note)
    `);
}

export async function deleteCampaign(id: string): Promise<void> {
  const pool = await getDb();
  await pool.request().input("id", id).query(`DELETE FROM wa_campaigns WHERE id = @id::uuid`);
}
