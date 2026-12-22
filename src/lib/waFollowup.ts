import { getDb } from "@/lib/db";
import { SITE_URL } from "@/lib/seo";
import { sendWhatsAppText, sendWhatsAppImage } from "@/lib/waSend";
import { getConvo, saveConvo, markFollowupSent } from "@/lib/waConvo";
import type { ChatTurn } from "@/lib/waGemini";

/*
 * Review follow-up nudge for silent WhatsApp customers.
 *
 * Who gets it (all must hold):
 *   - silent for >= WA_FOLLOWUP_SILENT_HOURS (default 6h) with no thread activity
 *   - still inside WhatsApp's 24h service window (so the send is FREE — no paid
 *     message template; see waSend.ts). We hard-guard on the customer's last
 *     INBOUND message, not just thread activity.
 *   - never followed up before (followup_sent_at IS NULL — once per customer)
 *   - the bot is NOT paused for them (paused = manual handover → the owner is
 *     handling it; "manual customers" are skipped)
 *   - they have NOT placed an order: no pending/placed wa_pending_orders row and
 *     no ordered/paid/shipped inbox label
 *
 * What it sends: a Sinhala order-nudge + WhatsApp-channel invite (CAPTION) +
 * the 4 customer-review screenshots (served from /public/wa-reviews). Then it
 * stamps followup_sent_at so it never
 * repeats. Each customer is isolated in try/catch so one failure never aborts
 * the batch. Triggered hourly by the Vercel Cron at /api/wa/followup.
 */

const SILENT_HOURS = Number(process.env.WA_FOLLOWUP_SILENT_HOURS || 6);

// Served statically from public/wa-reviews (see sendWhatsAppImage: needs a URL).
export const REVIEW_IMAGES = [
  `${SITE_URL}/wa-reviews/review-1.png`,
  `${SITE_URL}/wa-reviews/review-2.png`,
  `${SITE_URL}/wa-reviews/review-3.png`,
  `${SITE_URL}/wa-reviews/review-4.png`,
];

export const CAPTION = `ඔයා මේ බැලුව order එක දානවද සර් ?
⭕ශොර්ට්ස් 3ක් ගත්තම Free Delivery  හම්බෙන Offer එකක් තියෙනවා....
⭕ඔර්ඩර් එකක් දාගන්න ඕන ?
මට තව විස්තර ලබාගන්න ඕන ♻
ඔව්ව් දානවා ❇
නෑ එපා 🚫

---

🚨 Join the EssenceFit WhatsApp Channel
Get updates, new drops, and exclusive offers first! 👕💪
👉 https://whatsapp.com/channel/0029Vb7a4Nk35fLqoP0LIT1P`;

// Hard stop below Meta's 24h free-window so a borderline send never gets rejected
// (or billed as a template). Candidates past this are skipped until next order.
const WINDOW_HOURS = 23.5;

export type FollowupResult = { eligible: number; sent: number; skipped: number };

export async function runReviewFollowups(): Promise<FollowupResult> {
  const pool = await getDb();
  const res = await pool
    .request()
    .input("minHours", SILENT_HOURS)
    // queryRaw: wa_conversations is snake_case + jsonb; .query() would PascalCase-
    // remap keys and break the reads below. The `?|` jsonb operator is safe — the
    // shim only rewrites @params, and pg uses $n placeholders (never `?`).
    //
    // "Silent" and the 24h window are both measured from the customer's LAST
    // INBOUND message (last_user_ts), NOT updated_at — updated_at is also bumped
    // by our own replies and by delivery/read-status webhooks, so a thread can
    // look "active" while the customer actually went quiet >24h ago (window
    // closed → a free-form send would fail / bill as a template).
    .queryRaw(`
      SELECT s.wa_id, s.last_user_ts
      FROM (
        SELECT c.wa_id,
               (SELECT elem->>'ts'
                  FROM jsonb_array_elements(c.history) elem
                 WHERE elem->>'role' = 'user' AND elem ? 'ts'
                 ORDER BY elem->>'ts' DESC
                 LIMIT 1) AS last_user_ts
        FROM wa_conversations c
        WHERE c.followup_sent_at IS NULL
          AND COALESCE(c.paused, false) = false
          AND NOT EXISTS (
            SELECT 1 FROM wa_pending_orders po
            WHERE po.wa_id = c.wa_id AND po.status IN ('pending','placed')
          )
          AND NOT (COALESCE(c.labels, '[]'::jsonb) ?| array['ordered','paid','shipped'])
          AND jsonb_typeof(c.history) = 'array'
          AND c.history <> '[]'::jsonb
      ) s
      WHERE s.last_user_ts IS NOT NULL
        AND s.last_user_ts::timestamptz < now() - make_interval(hours => @minHours::int)
        AND s.last_user_ts::timestamptz > now() - interval '23 hours'
      ORDER BY s.last_user_ts ASC
      LIMIT 50
    `);

  const rows = (res.recordset ?? []) as { wa_id: string; last_user_ts: string | null }[];
  const result: FollowupResult = { eligible: rows.length, sent: 0, skipped: 0 };

  for (const row of rows) {
    const waId = row.wa_id;
    try {
      // Hard 24h-window guard on the customer's last inbound. If we can't date it
      // (older turns had no ts), the updated_at filter above already kept us well
      // inside the window, so proceed.
      if (row.last_user_ts) {
        const ageHours = (Date.now() - new Date(row.last_user_ts).getTime()) / 3_600_000;
        if (!Number.isFinite(ageHours) || ageHours >= WINDOW_HOURS) {
          result.skipped++;
          continue;
        }
      }

      const textWamid = await sendWhatsAppText(waId, CAPTION);
      // If the very first send failed, the window is likely closed / creds are
      // down — don't mark, don't send images, let a future run retry in-window.
      if (!textWamid) {
        result.skipped++;
        continue;
      }

      const sentImages: { url: string; wamid: string }[] = [];
      for (const url of REVIEW_IMAGES) {
        const w = await sendWhatsAppImage(waId, url);
        if (w) sentImages.push({ url, wamid: w });
      }

      // Record the nudge in the thread so it shows in the admin inbox, then stamp
      // followup_sent_at so this customer is never nudged again.
      await recordFollowup(waId, CAPTION, textWamid, sentImages);
      await markFollowupSent(waId);
      result.sent++;
    } catch (err) {
      console.error(`[waFollowup] ${waId} failed:`, err);
      result.skipped++;
    }
  }

  console.log(
    `[waFollowup] eligible=${result.eligible} sent=${result.sent} skipped=${result.skipped}`
  );
  return result;
}

/**
 * Send the review follow-up to ONE customer on demand (owner clicks "Send
 * follow-up" in the inbox). Unlike the cron it skips all eligibility gates and
 * does NOT stamp followup_sent_at (so it can be re-sent / tested). Still only
 * works inside WhatsApp's 24h free window — a closed window makes the first send
 * fail and we report that. Records the turns with their wamid so the inbox shows
 * ✓ / ✓✓ delivery status.
 */
export async function sendFollowupTo(waId: string): Promise<{ ok: boolean; error?: string }> {
  const textWamid = await sendWhatsAppText(waId, CAPTION);
  if (!textWamid) {
    return { ok: false, error: "WhatsApp rejected the message — the free 24h reply window is likely closed for this customer." };
  }
  const sentImages: { url: string; wamid: string }[] = [];
  for (const url of REVIEW_IMAGES) {
    const w = await sendWhatsAppImage(waId, url);
    if (w) sentImages.push({ url, wamid: w });
  }
  await recordFollowup(waId, CAPTION, textWamid, sentImages);
  return { ok: true };
}

/** Append the follow-up (caption + images) to the conversation in one write.
 *  Each turn stores its WhatsApp message id (`wamid`) so the delivery/read
 *  status webhooks can advance it ✓ → ✓✓ → read. Without the wamid the turn is
 *  frozen at our optimistic ✓ forever (the bug this fixes). */
async function recordFollowup(
  waId: string,
  caption: string,
  captionWamid: string,
  images: { url: string; wamid: string }[]
): Promise<void> {
  try {
    const convo = await getConvo(waId);
    const ts = new Date().toISOString();
    const turns: ChatTurn[] = [
      { role: "model", text: caption, ts, wamid: captionWamid, status: "sent" },
      ...images.map(({ url, wamid }) => ({
        role: "model" as const,
        text: "",
        ts,
        media: { url },
        wamid,
        status: "sent" as const,
      })),
    ];
    convo.history = [...convo.history, ...turns];
    await saveConvo(convo);
  } catch (err) {
    console.error(`[waFollowup] recordFollowup ${waId} failed:`, err);
  }
}
