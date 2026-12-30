import { getDb } from "@/lib/db";
import type { ChatTurn, ChatMedia } from "@/lib/waGemini";
import { sanitizeLabels } from "@/lib/waLabels";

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
  labels: string[]; // owner-applied inbox labels (see waLabels.ts)
};

// Keep a long transcript so the admin inbox shows the full chat. The AI is fed
// only a recent slice of this (see waAgent), so a big store doesn't bloat prompts.
const HISTORY_MAX = 300;

export async function getConvo(waId: string): Promise<WaConvo> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("waId", waId)
    .query(`
      SELECT wa_id, profile_name, honorific, product_name, history, sent_images, labels
      FROM wa_conversations
      WHERE wa_id = @waId
    `);
  const row = (res.recordset ?? [])[0];
  if (!row) {
    return { waId, profileName: null, honorific: null, productName: null, history: [], sentImages: [], labels: [] };
  }
  return {
    waId,
    profileName: row.profile_name ?? null,
    honorific: row.honorific ?? null,
    productName: row.product_name ?? null,
    history: normalizeHistory(row.history),
    sentImages: Array.isArray(row.sent_images) ? (row.sent_images as string[]) : [],
    // defensive: read whether the driver kept `labels` lowercase or remapped it
    labels: sanitizeLabels(row.labels ?? row.Labels),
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

/**
 * Clear one conversation's chat — wipes the message history and the
 * already-sent-images memory, forgets the resolved product/honorific, resumes
 * the bot, and resets the follow-up clock. Keeps the contact row (profile name,
 * labels, referral) so it stays in the inbox but starts a FRESH chat. Used by
 * the admin "Clear chat" button for testing. Returns false if no row existed.
 */
export async function clearConvo(waId: string): Promise<boolean> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("waId", waId)
    .query(`
      UPDATE wa_conversations
      SET history = '[]'::jsonb,
          sent_images = '[]'::jsonb,
          product_name = NULL,
          honorific = NULL,
          paused = false,
          followup_sent_at = NULL,
          updated_at = now()
      WHERE wa_id = @waId
    `);
  return (res.rowsAffected?.[0] ?? 0) > 0;
}

/* ---- Manual-handover inbox (admin) ---- */

export type WaReferralInfo = { headline: string | null; body: string | null; sourceUrl: string | null };

/** The Click-to-WhatsApp ad a customer arrived from (captured on first inbound,
 *  stored in the `referral` jsonb). Returns null if they didn't come from an ad.
 *  queryRaw keeps the snake_case `referral` key intact. */
export async function getWaReferral(waId: string): Promise<WaReferralInfo | null> {
  try {
    const pool = await getDb();
    const res = await pool
      .request()
      .input("waId", waId)
      .queryRaw(`SELECT referral FROM wa_conversations WHERE wa_id = @waId`);
    const raw = res.recordset?.[0]?.referral;
    if (!raw) return null;
    const r = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown> | null;
    if (!r || typeof r !== "object") return null;
    const headline = (r.headline as string) || null;
    const body = (r.body as string) || null;
    const sourceUrl = (r.source_url as string) || null;
    if (!headline && !body && !sourceUrl) return null;
    return { headline, body, sourceUrl };
  } catch (err) {
    console.error("[waConvo] getWaReferral failed:", err);
    return null;
  }
}

export type WaConvoSummary = {
  waId: string;
  profileName: string | null;
  productName: string | null;
  paused: boolean;
  lastText: string | null;
  lastRole: "user" | "model" | null;
  unread: boolean; // customer messaged since the owner last opened the chat
  unreadCount: number; // how many unseen customer messages
  updatedAt: string;
  labels: string[]; // owner-applied inbox labels (see waLabels.ts)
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
    const LABELS: Record<string, string> = {
      image: "📷 Photo",
      sticker: "📷 Sticker",
      audio: "🎤 Voice message",
      video: "🎥 Video",
      document: "📄 Document",
    };
    const label = media.caption?.trim() || LABELS[media.kind ?? "image"] || "📎 Attachment";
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
export async function appendOutbound(waId: string, text: string, wamid?: string | null): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    { role: "model", text, ts: new Date().toISOString(), ...(wamid ? { wamid, status: "sent" as const } : {}) },
  ];
  await saveConvo(convo);
}

/** Record an outbound image (bot- or owner-sent, by public URL) for the inbox. */
export async function appendOutboundImage(waId: string, url: string, wamid?: string | null): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    { role: "model", text: "", ts: new Date().toISOString(), media: { url }, ...(wamid ? { wamid, status: "sent" as const } : {}) },
  ];
  await saveConvo(convo);
}

/** Record an outbound image sent by WhatsApp media id (owner device upload). */
export async function appendOutboundImageId(waId: string, id: string, wamid?: string | null): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    { role: "model", text: "", ts: new Date().toISOString(), media: { id }, ...(wamid ? { wamid, status: "sent" as const } : {}) },
  ];
  await saveConvo(convo);
}

/** Record an outbound document (e.g. a PDF invoice sent by media id) so the
 *  inbox thread shows it as a downloadable attachment. */
export async function appendOutboundDocId(
  waId: string,
  id: string,
  filename: string,
  wamid?: string | null
): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    {
      role: "model",
      text: `📄 ${filename}`,
      ts: new Date().toISOString(),
      media: { id, mime: "application/pdf", kind: "document", caption: filename },
      ...(wamid ? { wamid, status: "sent" as const } : {}),
    },
  ];
  await saveConvo(convo);
}

/** Record an outbound voice/audio clip (owner-recorded, sent by WhatsApp media
 *  id) so the inbox thread shows a player. `kind:"audio"` tells the renderer to
 *  use the <audio> control; `mime` lets the media proxy serve the right type. */
export async function appendOutboundAudioId(
  waId: string,
  id: string,
  mime: string,
  wamid?: string | null
): Promise<void> {
  const convo = await getConvo(waId);
  convo.history = [
    ...convo.history,
    {
      role: "model",
      text: "",
      ts: new Date().toISOString(),
      media: { id, mime, kind: "audio" },
      ...(wamid ? { wamid, status: "sent" as const } : {}),
    },
  ];
  await saveConvo(convo);
}

/** Attach a WhatsApp message id to the most recent outbound turn that doesn't have
 *  one yet (used for the bot's auto-reply, which is saved before it's sent). */
export async function setOutboundWamid(waId: string, wamid: string): Promise<void> {
  try {
    const convo = await getConvo(waId);
    for (let i = convo.history.length - 1; i >= 0; i--) {
      const t = convo.history[i];
      if (t.role === "model" && t.text && !t.wamid) {
        t.wamid = wamid;
        t.status = "sent";
        await saveConvo(convo);
        return;
      }
    }
  } catch (err) {
    console.error("[waConvo] setOutboundWamid failed:", err);
  }
}

/** Attach message ids to the bot's just-sent image turns (matched by URL) so
 *  their delivery/read status can be tracked like text messages. */
export async function setImageWamidsByUrl(
  waId: string,
  pairs: { url: string; wamid: string }[]
): Promise<void> {
  if (!pairs.length) return;
  try {
    const convo = await getConvo(waId);
    let changed = false;
    for (const { url, wamid } of pairs) {
      for (let i = convo.history.length - 1; i >= 0; i--) {
        const t = convo.history[i];
        if (t.role === "model" && t.media?.url === url && !t.wamid) {
          t.wamid = wamid;
          t.status = "sent";
          changed = true;
          break;
        }
      }
    }
    if (changed) await saveConvo(convo);
  } catch (err) {
    console.error("[waConvo] setImageWamidsByUrl failed:", err);
  }
}

const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 3 };

/** Update an outbound turn's delivery status from a WhatsApp status webhook.
 *  Only moves forward (sent → delivered → read); failed always wins. */
export async function updateStatusByWamid(
  waId: string,
  wamid: string,
  status: "sent" | "delivered" | "read" | "failed",
  error?: string | null
): Promise<void> {
  try {
    const convo = await getConvo(waId);
    const turn = convo.history.find((t) => t.wamid === wamid);
    if (!turn) return;
    const cur = turn.status ? STATUS_RANK[turn.status] ?? 0 : 0;
    if (status === "failed" || (STATUS_RANK[status] ?? 0) > cur) {
      turn.status = status;
      if (status === "failed" && error) turn.error = error;
      await saveConvo(convo);
    }
  } catch (err) {
    console.error("[waConvo] updateStatusByWamid failed:", err);
  }
}

/** Mark that the free "did you order?" follow-up has been sent (once per customer). */
export async function markFollowupSent(waId: string): Promise<void> {
  const pool = await getDb();
  await pool
    .request()
    .input("waId", waId)
    .query(`UPDATE wa_conversations SET followup_sent_at = now() WHERE wa_id = @waId`);
}

/** Mark a conversation as read (owner opened it) — clears the unread badge. */
export async function markConversationRead(waId: string): Promise<void> {
  const pool = await getDb();
  await pool
    .request()
    .input("waId", waId)
    .query(`UPDATE wa_conversations SET last_read_at = now() WHERE wa_id = @waId`);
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

/** Set the inbox labels for one conversation (validated against waLabels.ts). */
export async function setLabels(waId: string, labels: string[]): Promise<void> {
  const clean = sanitizeLabels(labels);
  const pool = await getDb();
  await pool
    .request()
    .input("waId", waId)
    .input("labels", JSON.stringify(clean))
    .query(`
      INSERT INTO wa_conversations (wa_id, labels, updated_at)
      VALUES (@waId, @labels::jsonb, now())
      ON CONFLICT (wa_id) DO UPDATE SET labels = EXCLUDED.labels, updated_at = now()
    `);
}

/** Recent conversations for the inbox list (newest first), with a preview. */
export async function listConversations(
  limit = 100,
  query?: string | null
): Promise<WaConvoSummary[]> {
  const pool = await getDb();
  const q = (query ?? "").trim();
  const like = q ? `%${q}%` : null;
  // Searches the number, profile name, product, AND the full chat text (so you
  // can find a conversation by an address, name or phone the customer typed).
  const res = await pool
    .request()
    .input("lim", limit)
    .input("q", like)
    .queryRaw(`
      SELECT wa_id, profile_name, product_name, COALESCE(paused, false) AS paused,
             history, updated_at, last_read_at, labels
      FROM wa_conversations
      WHERE (@q::text IS NULL
             OR wa_id ILIKE @q
             OR COALESCE(profile_name, '') ILIKE @q
             OR COALESCE(product_name, '') ILIKE @q
             OR history::text ILIKE @q)
      ORDER BY updated_at DESC
      LIMIT @lim
    `);
  return (res.recordset ?? []).map((r: Record<string, unknown>) => {
    const hist = normalizeHistory(r.history);
    const last = hist[hist.length - 1];
    // Unread = the customer's latest message is newer than when the owner last
    // opened this chat (and the customer spoke last). Use the last user turn's ts,
    // falling back to the row's updated_at for older turns without one.
    const lastReadAt = r.last_read_at ? String(r.last_read_at) : null;
    // Count customer messages newer than the owner's last open (no ts → counts
    // when never read). If the last turn is the customer's but we can't date any,
    // show at least 1.
    let unreadCount = hist.filter(
      (t) =>
        t.role === "user" &&
        (lastReadAt ? !!t.ts && new Date(t.ts) > new Date(lastReadAt) : true)
    ).length;
    // Only force "1" when the chat was NEVER opened (no lastReadAt) and we can't
    // date the messages. If it's been read, trust the count (0 = no red badge) —
    // otherwise a read chat whose last message is the customer's wrongly stays red.
    if (last?.role === "user" && unreadCount === 0 && !lastReadAt) unreadCount = 1;
    if (last?.role !== "user") unreadCount = 0; // bot/owner replied last → nothing pending
    return {
      waId: r.wa_id as string,
      profileName: (r.profile_name as string) ?? null,
      productName: (r.product_name as string) ?? null,
      paused: !!r.paused,
      lastText: last?.text ?? null,
      lastRole: last?.role ?? null,
      unread: unreadCount > 0,
      unreadCount,
      updatedAt: String(r.updated_at),
      labels: sanitizeLabels(r.labels),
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
