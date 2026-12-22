"use server";

import { requireAdmin } from "@/lib/adminAuth";
import {
  listConversations,
  getConvo,
  isPaused,
  setPaused,
  appendOutbound,
  appendOutboundImage,
  appendOutboundImageId,
  appendOutboundAudioId,
  markConversationRead,
  setLabels,
  getWaReferral,
  type WaConvoSummary,
  type WaReferralInfo,
} from "@/lib/waConvo";
import { getCustomerSummary, type CustomerSummary } from "@/lib/returnCustomers";
import {
  sendWhatsAppText,
  sendWhatsAppImage,
  uploadWhatsAppMedia,
  sendWhatsAppImageById,
  sendWhatsAppAudioById,
} from "@/lib/waSend";
import type { ChatTurn } from "@/lib/waGemini";

const PUBLIC_BASE = process.env.WA_PUBLIC_BASE_URL || "https://essencefit.lk";

/*
 * Manual chat inbox (handover) for the WhatsApp bot. The Cloud API number isn't
 * in the normal WhatsApp app — every message hits the webhook — so this is the
 * owner's way to read a conversation and reply by hand. Replies are inside the
 * 24h customer-service window → FREE. `requireAdmin` gates every action.
 */

export type WaThread = {
  waId: string;
  profileName: string | null;
  productName: string | null;
  paused: boolean;
  history: ChatTurn[];
  lastInboundAt: string | null; // the customer's last message time → 24h free window
  labels: string[];
  customer: CustomerSummary; // order history + return flags, matched by phone
  referral: WaReferralInfo | null; // the Click-to-WhatsApp ad they arrived from
};

export async function listWaConversations(query?: string): Promise<WaConvoSummary[]> {
  await requireAdmin();
  return listConversations(100, query);
}

export async function getWaThread(waId: string): Promise<WaThread> {
  await requireAdmin();
  const [convo, paused, customer, referral] = await Promise.all([
    getConvo(waId),
    isPaused(waId),
    getCustomerSummary(waId),
    getWaReferral(waId),
  ]);
  const lastInbound = [...convo.history].reverse().find((t) => t.role === "user" && t.ts);
  return {
    waId,
    profileName: convo.profileName,
    productName: convo.productName,
    paused,
    history: convo.history,
    lastInboundAt: lastInbound?.ts ?? null,
    labels: convo.labels,
    customer,
    referral,
  };
}

/** Set the inbox labels for a conversation. */
export async function setWaLabels(waId: string, labels: string[]): Promise<{ ok: true }> {
  await requireAdmin();
  await setLabels(waId, labels);
  return { ok: true };
}

/** Send a manual reply to the customer and record it in the thread. */
export async function sendWaReply(
  waId: string,
  text: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const body = (text ?? "").trim();
  if (!body) return { ok: false, error: "Message is empty." };
  const wamid = await sendWhatsAppText(waId, body);
  if (!wamid) {
    return {
      ok: false,
      error:
        "WhatsApp send failed — the free 24h reply window may have closed, or the token/number is misconfigured.",
    };
  }
  await appendOutbound(waId, body, wamid);
  return { ok: true };
}

/** Mark a conversation read (owner opened it) — clears its unread badge. */
export async function markWaRead(waId: string): Promise<{ ok: true }> {
  await requireAdmin();
  await markConversationRead(waId);
  return { ok: true };
}

/** Send an image to the customer. `url` may be a public absolute URL or a
 *  site-relative path like "/wa/corduroy-size-chart.jpg". Records it in the thread. */
export async function sendWaImage(
  waId: string,
  url: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const raw = (url ?? "").trim();
  if (!raw) return { ok: false, error: "No image URL." };
  const link = raw.startsWith("http")
    ? raw
    : `${PUBLIC_BASE}${raw.startsWith("/") ? "" : "/"}${raw}`;
  if (!/^https:\/\//i.test(link)) {
    return { ok: false, error: "Image must be a public https URL." };
  }
  const wamid = await sendWhatsAppImage(waId, link);
  if (!wamid) {
    return {
      ok: false,
      error: "WhatsApp rejected the image — check the URL is public & under 5MB, or the 24h window.",
    };
  }
  await appendOutboundImage(waId, link, wamid);
  return { ok: true };
}

/** Upload a device image (from the owner's computer/phone) straight to WhatsApp
 *  and send it — no public URL or file hosting needed. Records it in the thread. */
export async function uploadWaImage(
  waId: string,
  form: FormData
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const file = form.get("file");
  if (!(file instanceof File)) return { ok: false, error: "No file selected." };
  if (!file.type.startsWith("image/")) return { ok: false, error: "Please choose an image file." };
  if (file.size > 5 * 1024 * 1024) {
    return { ok: false, error: "Image is over 5MB — WhatsApp won't accept it. Use a smaller one." };
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const id = await uploadWhatsAppMedia(bytes, file.type, file.name || "image");
  if (!id) return { ok: false, error: "Upload to WhatsApp failed — try again." };
  const wamid = await sendWhatsAppImageById(waId, id);
  if (!wamid) {
    return { ok: false, error: "Sent the image but WhatsApp rejected it (the 24h window may have closed)." };
  }
  await appendOutboundImageId(waId, id, wamid);
  return { ok: true };
}

// WhatsApp-accepted audio MIME types (see Cloud API media docs). The browser
// recorder normalises to one of these before upload; webm is NOT accepted.
const WA_AUDIO_MIMES = new Set([
  "audio/aac", "audio/amr", "audio/mpeg", "audio/mp4", "audio/ogg", "audio/ogg; codecs=opus",
]);

/** Upload an owner-recorded voice clip (captured live in the inbox) straight to
 *  WhatsApp and send it as a voice/audio message. Manual-only — the bot never
 *  sends audio. Records it in the thread so it shows a player. */
export async function uploadWaVoice(
  waId: string,
  form: FormData
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const file = form.get("file");
  if (!(file instanceof File)) return { ok: false, error: "No voice clip." };
  // Normalise "audio/ogg; codecs=opus" → "audio/ogg" for the accept check.
  const baseMime = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!WA_AUDIO_MIMES.has(baseMime)) {
    return {
      ok: false,
      error: `WhatsApp won't accept this audio format (${file.type || "unknown"}). Try again — your browser should record a compatible one.`,
    };
  }
  if (file.size > 16 * 1024 * 1024) {
    return { ok: false, error: "Voice clip is over 16MB — record a shorter one." };
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  const id = await uploadWhatsAppMedia(bytes, baseMime, file.name || "voice");
  if (!id) return { ok: false, error: "Upload to WhatsApp failed — try again." };
  const wamid = await sendWhatsAppAudioById(waId, id);
  if (!wamid) {
    return { ok: false, error: "Sent the clip but WhatsApp rejected it (the free 24h window may have closed)." };
  }
  await appendOutboundAudioId(waId, id, baseMime, wamid);
  return { ok: true };
}

/** Pause (take over) or resume (hand back to bot) for one customer. */
export async function setWaPaused(waId: string, paused: boolean): Promise<{ ok: true }> {
  await requireAdmin();
  await setPaused(waId, paused);
  return { ok: true };
}
