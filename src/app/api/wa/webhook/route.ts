import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { getStockBySize } from "@/lib/waStock";
import { parseSize, formatStockReply, detectHumanRequest, detectCustomizationIntent, detectWholesaleIntent, detectDeliveryInquiry, detectBranchInquiry } from "@/lib/waReply";
import {
  findNearestFardarBranch,
  firstBranchInTexts,
  formatBranchAnswer,
  BRANCH_AREA_ASK,
  BRANCH_ASK_MARKER,
} from "@/lib/fardarBranches";
import { runAgent, type WaReferral } from "@/lib/waAgent";
import {
  isPaused,
  recordInbound,
  recordInboundMedia,
  appendOutbound,
  setPaused,
  getConvo,
  setOutboundWamid,
  setImageWamidsByUrl,
  updateStatusByWamid,
} from "@/lib/waConvo";
import { notifyHumanHandoff } from "@/lib/waNotify";
import {
  sendWhatsAppText as sendText,
  sendWhatsAppImage as sendImage,
  markWhatsAppRead as markRead,
  sendTypingIndicator as showTyping,
  sendWhatsAppReaction as react,
} from "@/lib/waSend";

/* WhatsApp Cloud API webhook (Phase 1).
 *
 * GET  — Meta's one-time verification handshake. When you set the Callback URL
 *        in the app's WhatsApp → Configuration page, Meta calls this with
 *        ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=… — we echo the
 *        challenge back only if the token matches WHATSAPP_VERIFY_TOKEN.
 *
 * POST — every inbound message (and delivery status) lands here. For now we
 *        reply to text messages with a simple canned greeting to prove the loop
 *        end-to-end. Later phases swap this for the Claude + live-stock logic.
 *
 * Env vars (set these in Vercel → Project → Settings → Environment Variables):
 *   WHATSAPP_VERIFY_TOKEN     — any secret string you invent; paste the SAME
 *                               value into Meta's "Verify token" box.
 *   WHATSAPP_TOKEN            — the access token from the API Setup page.
 *   WHATSAPP_PHONE_NUMBER_ID  — the Phone Number ID (test: 1396464750225919).
 *   WHATSAPP_APP_SECRET       — (optional) the app secret, to verify Meta's
 *                               signature. If unset, signature check is skipped.
 *   WHATSAPP_GRAPH_VERSION    — (optional) Graph API version, defaults to v21.0.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Standard delivery-status reply used only on the AI-down fallback path (the AI
// phrases its own, context-aware version via the prompt). Owner is alerted on
// Telegram to check Fardar's system and send the real status.
const FALLBACK_DELIVERY_REPLY =
  "ඔබගේ ඇණවුම අප වෙත ලබාදුන් දිනයේම සවස, අප විසින් බෙදාහැරීමේ කටයුතු සඳහා *Fardar* බෙදාහැරීමේ ආයතනය වෙත භාරදීමට කටයුතු කරනු ලැබේ. 😊\n\n" +
  "මම ඔවුන්ගේ බෙදාහැරීමේ පද්ධතිය පරීක්ෂා කර, ඔබගේ ඇණවුමේ නවතම තත්ත්වය පිළිබඳව ඉක්මනින්ම ඔබට දැනුම් දෙන්නම්.\n\n" +
  "ඔබගේ ඉවසීම සහ සහයෝගයට බොහොම ස්තූතියි! ❤️";

/* ---- GET: verification handshake ---- */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (mode === "subscribe" && token && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    // Meta expects the raw challenge back as plain text, status 200.
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

/* ---- POST: incoming messages + statuses ---- */
export async function POST(req: NextRequest) {
  // Read the RAW body first — signature verification needs the exact bytes.
  const raw = await req.text();

  if (!verifySignature(req, raw)) {
    return new NextResponse("Invalid signature", { status: 401 });
  }

  // Always return 200 quickly so Meta doesn't retry. Do the work, but never
  // let an error bubble into a non-200 (that would make Meta resend the event).
  try {
    const body = JSON.parse(raw) as WaWebhookBody;

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        // Delivery/read statuses arrive with `statuses`, not `messages` — ignore.
        // The sender's WhatsApp display name travels alongside the message, in
        // value.contacts — used to guess the honorific (sir/miss/dear).
        const profileName = value?.contacts?.[0]?.profile?.name ?? null;
        // Delivery/read receipts for messages WE sent → update their status so the
        // admin inbox can show ✓ sent / ✓✓ delivered / ✓✓ read.
        for (const st of value?.statuses ?? []) {
          if (st.id && st.recipient_id && st.status) {
            // On failure, capture WhatsApp's error (code + title + details) so the
            // inbox can show WHY a send failed instead of a bare ✗.
            let errText: string | null = null;
            if (st.status === "failed") {
              const e = st.errors?.[0];
              errText = e
                ? [e.code, e.title, e.error_data?.details || e.message].filter(Boolean).join(" — ")
                : "failed";
              console.error(`[wa/webhook] message ${st.id} to ${st.recipient_id} FAILED: ${errText}`);
            }
            await updateStatusByWamid(st.recipient_id, st.id, st.status, errText);
          }
        }
        for (const msg of value?.messages ?? []) {
          // Meta re-delivers a webhook if it doesn't get a prompt 200 (and
          // occasionally even when it does). Each delivery carries the same
          // message id, so skip ones we've already handled to avoid double
          // replies. Best-effort (per warm instance); see note on seen set.
          if (msg.id && alreadySeen(msg.id)) continue;
          await handleInboundMessage(msg, profileName);
        }
      }
    }
  } catch (err) {
    // Log for debugging in Vercel; still ack with 200.
    console.error("[wa/webhook] error:", err instanceof Error ? err.message : err);
  }

  return NextResponse.json({ ok: true });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* A short, human-like "typing…" pause before the NEXT bubble, so a multi-part
 * reply (text → image → size-ask) arrives naturally instead of all at once.
 * Re-shows the typing indicator (it clears when the previous bubble sent) and
 * waits a brief, length-proportional beat. Kept bounded (≤~1.1s) because the
 * webhook acks Meta only after the work finishes — a slow 200 triggers resends. */
async function paceBeforeNextBubble(msgId: string | undefined, nextText?: string): Promise<void> {
  if (msgId) void showTyping(msgId);
  await sleep(Math.min(1100, 450 + (nextText?.length ?? 0) * 10));
}

/* ---- Phase 2b logic: AI reply, with the 2a stock reply as a safety net ---- */
async function handleInboundMessage(
  msg: WaMessage,
  profileName: string | null
): Promise<void> {
  const from = msg.from; // customer's wa_id (phone)
  if (!from) return;

  // Blue-tick the customer's message so they know it was received (standard UX).
  if (msg.id) void markRead(msg.id);

  if (msg.type === "text" && msg.text?.body) {
    const text = msg.text.body;
    console.log(`[wa/webhook] inbound ${from}${profileName ? ` (${profileName})` : ""}: ${preview(text)}`);

    // 0) Manual handover: if the owner paused the bot for this customer (from the
    // admin inbox), stay silent — just store the inbound so the human sees it.
    if (await isPaused(from)) {
      await recordInbound(from, text, profileName);
      console.log(`[wa/webhook] ${from} is paused (manual) — stored inbound, no auto-reply`);
      return;
    }

    // 0b) Explicit "I need a human" / complaint / return → hand off deterministically
    // (works even if the AI is down): store it, pause the bot, alert the owner, and
    // tell the customer a team member will reply. The AI also emits [[HANDOFF:support]]
    // for subtler phrasings it recognises.
    if (detectHumanRequest(text)) {
      await recordInbound(from, text, profileName);
      await setPaused(from, true);
      await notifyHumanHandoff({ waId: from, profileName, reason: "support", lastText: text });
      await sendText(from, "Hari dear 🙏 Team member kenek oyata reply karai. Poddak inna.");
      console.log(`[wa/webhook] ${from} human-support request — paused + owner notified`);
      return;
    }

    // 0b2) Wholesale / bulk / resale inquiry → the bot NEVER quotes wholesale prices
    // (a human does). So acknowledge warmly, ask for product + quantity, then go
    // MANUAL (pause) and alert the owner on Telegram — same handoff as a human request.
    if (detectWholesaleIntent(text)) {
      await recordInbound(from, text, profileName);
      await setPaused(from, true);
      await notifyHumanHandoff({ waId: from, profileName, reason: "wholesale", lastText: text });
      await sendText(
        from,
        "ඔව්! 😊 EssenceFit වෙතින් තොග වශයෙන් ඇණවුම් ලබාගැනීම සඳහා විමසිය හැකියි.\n\n" +
          "ඔබට අවශ්‍ය Product එක සහ ප්‍රමාණය (Quantity) අපට සඳහන් කරන්න. ඒ අනුව අදාළ මිල ගණන් සහ ලබාගත හැකි විශේෂ මිල පහසුකම් පිළිබඳව දැනුම් දෙන්නම්. ❤️"
      );
      console.log(`[wa/webhook] ${from} wholesale inquiry — paused + owner notified (Telegram)`);
      return;
    }

    // 0c) Customization/print/DTF mentioned → EARLY heads-up email so the owner can
    // jump in, but DON'T pause — the bot still gathers the design this turn. Only on
    // the FIRST mention (scan prior history) so repeated custom talk doesn't re-email.
    if (detectCustomizationIntent(text)) {
      try {
        const convo = await getConvo(from);
        const alreadyMentioned = convo.history.some(
          (tn) => tn.role === "user" && detectCustomizationIntent(tn.text)
        );
        if (!alreadyMentioned) {
          await notifyHumanHandoff({
            waId: from,
            profileName,
            reason: "customization",
            lastText: text,
            paused: false,
          });
          console.log(`[wa/webhook] ${from} customization mention — early heads-up emailed (bot continues)`);
        }
      } catch (err) {
        console.error("[wa/webhook] customization heads-up failed:", err);
      }
    }

    // Delivery-BRANCH inquiry — answer the nearest Fardar branch + numbers from
    // the customer's address (deterministic; the AI doesn't know the branch list).
    // If we have no address yet, ask for their area; when they reply with a town
    // (right after that ask), answer the branch. Never pauses / hands off.
    {
      const convo = await getConvo(from);
      const lastModel = [...convo.history].reverse().find((t) => t.role === "model");
      const isFollowUp = !!lastModel?.text?.includes(BRANCH_ASK_MARKER);
      const userTexts = [...convo.history].reverse().filter((t) => t.role === "user").map((t) => t.text);

      if (detectBranchInquiry(text) || (isFollowUp && !!findNearestFardarBranch(text))) {
        if (msg.id) void showTyping(msg.id);
        await recordInbound(from, text, profileName);
        // Prefer the current message, then the most recent address in the thread.
        const branch = findNearestFardarBranch(text) || firstBranchInTexts([text, ...userTexts]);
        const reply = branch ? formatBranchAnswer(branch) : BRANCH_AREA_ASK;
        const wamid = await sendText(from, reply, msg.id);
        if (wamid) await appendOutbound(from, reply, wamid);
        console.log(`[wa/webhook] ${from} branch inquiry — ${branch ? `answered ${branch.name}` : "asked for area"}`);
        return;
      }
    }

    // Show "typing…" to the customer while the AI composes the reply — it clears
    // when we send the reply (or after ~25s). Best-effort, never blocks.
    if (msg.id) void showTyping(msg.id);

    // 1) Try the AI brain (Claude) — product-scoped, Singlish, honorifics, images.
    try {
      const result = await runAgent({
        waId: from,
        text,
        profileName,
        referral: msg.referral ?? null,
      });
      if (result) {
        // Order: main text → images → trailing line (e.g. welcome desc → photos → size-ask).
        if (result.text) {
          // Quote the customer's message on our main reply (feels like a human
          // answering a specific question).
          const wamid = await sendText(from, result.text, msg.id);
          // attach the message id to the saved reply turn so we can track status
          // (skip for the welcome, where a trailing size-ask follows — avoids
          // attaching this id to the wrong turn)
          if (wamid && !result.trailingText) await setOutboundWamid(from, wamid);
        }
        const imgPairs: { url: string; wamid: string }[] = [];
        if (result.images.length && result.text) await paceBeforeNextBubble(msg.id);
        for (const link of result.images) {
          const w = await sendImage(from, link);
          if (w) imgPairs.push({ url: link, wamid: w });
        }
        if (imgPairs.length) await setImageWamidsByUrl(from, imgPairs);
        if (result.trailingText) {
          await paceBeforeNextBubble(msg.id, result.trailingText);
          await sendText(from, result.trailingText);
        }
        // Acknowledge a cleanly-captured order with a ❤️ on the customer's message.
        if (result.orderCaptured && msg.id) void react(from, msg.id, "❤️");
        console.log(
          `[wa/webhook] replied ${from} via AI (${result.images.length} img, ${result.text.length} chars)`
        );
        return;
      }
    } catch (err) {
      console.error("[wa/webhook] agent failed, falling back:", err);
    }

    // 2) Fallback (AI unavailable): deterministic 2a behaviour.
    const size = parseSize(text);
    if (size) {
      await sendText(from, await buildStockReply(size), msg.id);
      console.log(`[wa/webhook] replied ${from} via 2a stock fallback (size ${size})`);
      return;
    }
    // 2b) Delivery-time / arrival / dispatch / "where's my parcel" — the bot can't
    // read Fardar's live tracking, so send the standard Fardar reply and alert the
    // owner on Telegram to check and follow up. Does NOT pause (same as the AI path).
    if (detectDeliveryInquiry(text)) {
      await recordInbound(from, text, profileName);
      await notifyHumanHandoff({ waId: from, profileName, reason: "delivery", lastText: text, paused: false });
      await sendText(from, FALLBACK_DELIVERY_REPLY);
      console.log(`[wa/webhook] ${from} delivery inquiry (AI down) — Fardar reply + owner alerted (Telegram)`);
      return;
    }
    // AI momentarily unavailable and not a bare size — a brief neutral line is
    // far less confusing than re-sending the full welcome mid-conversation.
    await sendText(from, "Poddak inna dear 🙏 podi delay ekak. Ayemath ekpaarak evannada?");
    console.log(`[wa/webhook] replied ${from} via neutral holding line (AI down, no size)`);
    return;
  }

  // Media (image/document/video/…): store it so the owner can see it in the
  // inbox (customers send designs for customization and payment slips this way —
  // previously these were dropped). The bot can't read the image, so it just
  // acknowledges; the inbox shows it with a "new" flag.
  const media = extractMedia(msg);
  if (media) {
    const paused = await isPaused(from);
    await recordInboundMedia(from, media, profileName);
    // A design or payment slip almost always needs a person — so on the first
    // image, hand off: pause the bot and alert the owner. If already paused, the
    // owner is handling it, so just store it quietly.
    if (!paused) {
      await setPaused(from, true);
      await notifyHumanHandoff({ waId: from, profileName, reason: "image" });
      await sendText(from, "Oyage message eka labuna dear 🙏 Team eken check karala reply karai.");
    }
    console.log(
      `[wa/webhook] inbound ${from}: media(${msg.type}) stored${paused ? " (paused)" : " — paused + owner notified"}`
    );
    return;
  }

  // Other non-text (button, location, etc.) — acknowledge for now.
  console.log(`[wa/webhook] inbound ${from}: non-text (${msg.type ?? "unknown"}) — canned ack`);
  await sendText(
    from,
    "Thanks! 🙏 We received your message. A team member will assist you shortly."
  );
}

/** Fetches live stock for a size and formats the reply (graceful on DB error). */
async function buildStockReply(size: string): Promise<string> {
  try {
    const stock = await getStockBySize(size);
    return formatStockReply(size, stock);
  } catch (err) {
    console.error("[wa/webhook] getStockBySize failed:", err);
    return (
      `Size ${size} ගැන බලන්න පොඩි issue එකක් 🙏 ` +
      `පොඩ්ඩක් ඉඳලා ආයෙ try කරන්න, නැත්නම් අපි manually බලලා කියන්නම්.`
    );
  }
}

/* ---- Optional signature verification (Meta signs POST bodies) ---- */
function verifySignature(req: NextRequest, raw: string): boolean {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) return true; // not configured yet — skip during initial testing

  const header = req.headers.get("x-hub-signature-256") || "";
  const expected =
    "sha256=" + crypto.createHmac("sha256", appSecret).update(raw).digest("hex");
  // Constant-time compare; lengths must match or timingSafeEqual throws.
  try {
    return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
  } catch {
    return false;
  }
}

/* ---- Pull a media reference (id/mime/caption/kind) out of a non-text message ---- */
function extractMedia(
  msg: WaMessage
): { id: string; mime?: string; caption?: string; kind: "image" | "audio" | "video" | "document" } | null {
  const picks: [WaMedia | undefined, "image" | "audio" | "video" | "document"][] = [
    [msg.image, "image"],
    [msg.sticker, "image"],
    [msg.audio, "audio"], // voice notes arrive as audio
    [msg.video, "video"],
    [msg.document, "document"],
  ];
  for (const [m, kind] of picks) {
    if (m?.id) return { id: m.id, mime: m.mime_type, caption: m.caption, kind };
  }
  return null;
}

/* ---- Truncate a message for one-line logs (keeps PII out of long log dumps) ---- */
function preview(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? clean.slice(0, 80) + "…" : clean;
}

/* ---- Best-effort webhook de-duplication ----
 * Meta may deliver the same message id more than once. We remember recently
 * seen ids in-process to drop duplicates. This survives only within a warm
 * serverless instance (Fluid Compute reuses instances, so it catches the common
 * rapid-retry case); a cold start forgets. For hard idempotency across instances,
 * promote this to a DB/Redis check keyed on message id — tracked for Phase 2b. */
const SEEN_MAX = 500;
const seen = new Set<string>();
function alreadySeen(id: string): boolean {
  if (seen.has(id)) return true;
  seen.add(id);
  if (seen.size > SEEN_MAX) {
    // Drop the oldest entry (insertion order) to cap memory.
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return false;
}

/* ---- Minimal payload types (only the fields we read) ---- */
type WaMedia = { id?: string; mime_type?: string; caption?: string };
type WaMessage = {
  id?: string;
  from?: string;
  type?: string;
  text?: { body?: string };
  // Media payloads (only the fields we read). Caption is present on image/video/document.
  image?: WaMedia;
  document?: WaMedia;
  video?: WaMedia;
  audio?: WaMedia;
  sticker?: WaMedia;
  // Present on the first message when the customer tapped a Click-to-WhatsApp ad.
  referral?: WaReferral;
};
type WaContact = { profile?: { name?: string }; wa_id?: string };
type WaStatusEvent = {
  id?: string;
  recipient_id?: string;
  status?: "sent" | "delivered" | "read" | "failed";
  errors?: {
    code?: number;
    title?: string;
    message?: string;
    error_data?: { details?: string };
  }[];
};
type WaWebhookBody = {
  entry?: {
    changes?: {
      value?: { messages?: WaMessage[]; contacts?: WaContact[]; statuses?: WaStatusEvent[] };
    }[];
  }[];
};
