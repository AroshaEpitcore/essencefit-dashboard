import { getDb } from "@/lib/db";
import type { ChatTurn, ChatMedia } from "@/lib/waGemini";

/*
 * Per-customer conversation memory for the WhatsApp bot (Phase 2b), backed by
 * the wa_conversations table. Lets the bot remember the ad's product, the
 * honorific, and recent chat across stateless webhook calls.
 */

export type WaConvo = {
  waId: string;
  profileName: string | null;
  honorific: string | null;
  productName: string | null;
  history: ChatTurn[];
  sentImages: string[]; // image keys already sent → don't auto-resend
};

const HISTORY_MAX = 20; // keep the last N turns (incl. image turns) — bounds the prompt

export async function getConvo(waId: string): Promise<WaConvo> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("waId", waId)
    .query(`
      SELECT wa_id, profile_name, honorific, product_name, history, sent_images
      FROM wa_conversations
      WHERE wa_id = @waId
    `);
  const row = (res.recordset ?? [])[0];
  if (!row) {
    return { waId, profileName: null, honorific: null, productName: null, history: [], sentImages: [] };
  }
  return {
    waId,
    profileName: row.profile_name ?? null,
    honorific: row.honorific ?? null,
    productName: row.product_name ?? null,
    history: normalizeHistory(row.history),
    sentImages: Array.isArray(row.sent_images) ? (row.sent_images as string[]) : [],
  };
}

/** Upsert the conversation, trimming history to the last HISTORY_MAX turns. */
export async function saveConvo(convo: WaConvo, referral?: unknown): Promise<void> {
  const history = convo.history.slice(-HISTORY_MAX);
  const pool = await getDb();
  await pool
    .request()
    .input("waId", convo.waId)
    .input("profileName", convo.profileName)
    .input("honorific", convo.honorific)
    .input("productName", convo.productName)
    .input("referral", referral ? JSON.stringify(referral) : null)
    .input("history", JSON.stringify(history))
    .input("sentImages", JSON.stringify(convo.sentImages ?? []))
    .query(`
      INSERT INTO wa_conversations
        (wa_id, profile_name, honorific, product_name, referral, history, sent_images, updated_at)
      VALUES
        (@waId, @profileName, @honorific, @productName, @referral::jsonb, @history::jsonb, @sentImages::jsonb, now())
      ON CONFLICT (wa_id) DO UPDATE SET
        profile_name = COALESCE(EXCLUDED.profile_name, wa_conversations.profile_name),
        honorific    = COALESCE(EXCLUDED.honorific, wa_conversations.honorific),
        product_name = COALESCE(EXCLUDED.product_name, wa_conversations.product_name),
        referral     = COALESCE(EXCLUDED.referral, wa_conversations.referral),
        history      = EXCLUDED.history,
        sent_images  = EXCLUDED.sent_images,
        updated_at   = now()
    `);
}

/* ---- Manual-handover inbox (admin) ---- */

export type WaConvoSummary = {
  waId: string;
  profileName: string | null;
  productName: string | null;
  paused: boolean;
  lastText: string | null;
  lastRole: "user" | "model" | null;
  updatedAt: string;
};

/** Is the bot paused for this customer? Fails OPEN (returns false) so a DB hiccup
 *  never silences the bot. queryRaw keeps the snake_case/`paused` key intact. */
export async function isPaused(waId: string): Promise<boolean> {
  try {
    const pool = await getDb();
    const res = await pool
      .request()
      .input("waId", waId)
      .queryRaw(`SELECT paused FROM wa_conversations WHERE wa_id = @waId`);
    return !!res.recordset?.[0]?.paused;
  } catch (err) {
    console.error("[waConvo] isPaused failed:", err);
    return false;
  }
}

/** Store an inbound customer message when the bot is paused (no AI reply). */
export async function recordInbound(
  waId: string,
  text: string,
  profileName?: string | null
): Promise<void> {
  try {
    const convo = await getConvo(waId);
    convo.history = [...convo.history, { role: "user", text, ts: new Date().toISOString() }];
    if (profileName && !convo.profileName) convo.profileName = profileName;
    await saveConvo(convo);
  } catch (err) {
    console.error("[waConvo] recordInbound failed:", err);
  }
}

/** Store an inbound media message (image/doc/…) so the admin inbox can show it.
 *  The turn's `text` is the caption or a "📷 Photo" placeholder (also used as the
 *  conversation-list preview); `media` holds the WhatsApp media id for the proxy. */
export async function recordInboundMedia(
  waId: string,
  media: ChatMedia,
  profileName?: string | null
): Promise<void> {
  try {
    const convo = await getConvo(waId);
    const label = media.caption?.trim() || "📷 Photo";
    convo.history = [
      ...convo.history,
      { role: "user", text: label, ts: new Date().toISOString(), media },
    ];
    if (profileName && !convo.profileName) convo.profileName = profileName;
    await saveConvo(convo);
  } catch (err) {
    console.error("[waConvo] recordInboundMedia failed:", err);
  }
}

/** Append a manual (owner) reply to the thread so context stays coherent. */
export async function appendOutbound(waId: string, text: string): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [...convo.history, { role: "model", text, ts: new Date().toISOString() }];
  await saveConvo(convo);
}

/** Record an outbound image (bot- or owner-sent, by public URL) for the inbox. */
export async function appendOutboundImage(waId: string, url: string): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    { role: "model", text: "", ts: new Date().toISOString(), media: { url } },
  ];
  await saveConvo(convo);
}

/** Record an outbound image sent by WhatsApp media id (owner device upload). */
export async function appendOutboundImageId(waId: string, id: string): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    { role: "model", text: "", ts: new Date().toISOString(), media: { id } },
  ];
  await saveConvo(convo);
}

/** Pause / resume the bot for one customer (manual handover toggle). */
export async function setPaused(waId: string, paused: boolean): Promise<void> {
  const pool = await getDb();
  await pool
    .request()
    .input("waId", waId)
    .input("paused", paused)
    .query(`
      INSERT INTO wa_conversations (wa_id, paused, updated_at)
      VALUES (@waId, @paused, now())
      ON CONFLICT (wa_id) DO UPDATE SET paused = EXCLUDED.paused, updated_at = now()
    `);
}

/** Recent conversations for the inbox list (newest first), with a preview. */
export async function listConversations(limit = 100): Promise<WaConvoSummary[]> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("lim", limit)
    .queryRaw(`
      SELECT wa_id, profile_name, product_name, COALESCE(paused, false) AS paused,
             history, updated_at
      FROM wa_conversations
      ORDER BY updated_at DESC
      LIMIT @lim
    `);
  return (res.recordset ?? []).map((r: Record<string, unknown>) => {
    const hist = normalizeHistory(r.history);
    const last = hist[hist.length - 1];
    return {
      waId: r.wa_id as string,
      profileName: (r.profile_name as string) ?? null,
      productName: (r.product_name as string) ?? null,
      paused: !!r.paused,
      lastText: last?.text ?? null,
      lastRole: last?.role ?? null,
      updatedAt: String(r.updated_at),
    };
  });
}

function normalizeHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is ChatTurn =>
        !!t &&
        (t.role === "user" || t.role === "model") &&
        typeof t.text === "string"
    )
    .slice(-HISTORY_MAX);
}
