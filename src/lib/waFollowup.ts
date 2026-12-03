import { getDb } from "@/lib/db";
import { sendWhatsAppText } from "@/lib/waSend";
import { appendOutbound, markFollowupSent } from "@/lib/waConvo";
import type { ChatTurn } from "@/lib/waGemini";

/*
 * Free "did you decide to order?" follow-up. Sent ONLY while still inside
 * WhatsApp's 24-hour free window (so it never costs a paid template), to
 * customers who chatted, went quiet for 5+ hours, and didn't order. Once per
 * customer. Triggered by a cron hitting /api/wa/followup.
 */

const QUIET_MS = 5 * 60 * 60 * 1000; // quiet at least 5h
const WINDOW_MS = 24 * 60 * 60 * 1000; // still inside the free 24h window

// The owner's exact follow-up message (from the /whatsapp templates).
const FOLLOWUP_MESSAGE = `ඔයා මේ බැලුව order එක දානවද සර් ?
⭕ශොර්ට්ස් 3ක් ගත්තම Free Delivery  හම්බෙන Offer එකක් තියෙනවා....
⭕ඔර්ඩර් එකක් දාගන්න ඕන ?
මට තව විස්තර ලබාගන්න ඕන ♻
ඔව්ව් දානවා ❇
නෑ එපා 🚫

---

🚨 Join the EssenceFit WhatsApp Channel
Get updates, new drops, and exclusive offers first! 👕💪
👉 https://whatsapp.com/channel/0029Vb7a4Nk35fLqoP0LIT1P`;

export async function runFollowups(): Promise<{ sent: number; checked: number }> {
  const pool = await getDb();

  // Candidates: never followed up, bot not paused (owner isn't handling them),
  // and last activity 5–24h ago (so they're quiet but still in the free window).
  const res = await pool.request().queryRaw(`
    SELECT wa_id, history
    FROM wa_conversations
    WHERE followup_sent_at IS NULL
      AND COALESCE(paused, false) = false
      AND updated_at < now() - interval '5 hours'
      AND updated_at > now() - interval '24 hours'
    LIMIT 200
  `);
  const rows = (res.recordset ?? []) as { wa_id: string; history: unknown }[];
  if (!rows.length) return { sent: 0, checked: 0 };

  // Skip anyone already in the order pipeline (a pending/placed order exists).
  const ids = rows.map((r) => r.wa_id);
  const po = await pool
    .request()
    .input("ids", ids)
    .queryRaw(`SELECT DISTINCT wa_id FROM wa_pending_orders WHERE wa_id = ANY(@ids)`);
  const ordered = new Set((po.recordset ?? []).map((r: Record<string, unknown>) => r.wa_id as string));

  const now = Date.now();
  let sent = 0;
  let checked = 0;
  for (const r of rows) {
    checked++;
    if (ordered.has(r.wa_id)) continue;
    const hist = (Array.isArray(r.history) ? r.history : []) as ChatTurn[];
    const lastUser = [...hist].reverse().find((t) => t.role === "user" && t.ts);
    if (!lastUser?.ts) continue; // need a dated inbound to be sure about the window
    const age = now - new Date(lastUser.ts).getTime();
    if (age < QUIET_MS || age >= WINDOW_MS) continue; // only [5h, 24h)

    const wamid = await sendWhatsAppText(r.wa_id, FOLLOWUP_MESSAGE);
    if (wamid) {
      try {
        await appendOutbound(r.wa_id, FOLLOWUP_MESSAGE, wamid);
      } catch (err) {
        console.error("[wa/followup] appendOutbound failed:", err);
      }
      await markFollowupSent(r.wa_id);
      sent++;
    }
  }
  console.log(`[wa/followup] checked ${checked}, sent ${sent}`);
  return { sent, checked };
}
