"use server";

import { requireAdmin } from "@/lib/adminAuth";
import {
  listConversations,
  getConvo,
  isPaused,
  setPaused,
  appendOutbound,
  type WaConvoSummary,
} from "@/lib/waConvo";
import { sendWhatsAppText } from "@/lib/waSend";
import type { ChatTurn } from "@/lib/waGemini";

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
};

export async function listWaConversations(): Promise<WaConvoSummary[]> {
  await requireAdmin();
  return listConversations();
}

export async function getWaThread(waId: string): Promise<WaThread> {
  await requireAdmin();
  const [convo, paused] = await Promise.all([getConvo(waId), isPaused(waId)]);
  return {
    waId,
    profileName: convo.profileName,
    productName: convo.productName,
    paused,
    history: convo.history,
  };
}

/** Send a manual reply to the customer and record it in the thread. */
export async function sendWaReply(
  waId: string,
  text: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const body = (text ?? "").trim();
  if (!body) return { ok: false, error: "Message is empty." };
  const sent = await sendWhatsAppText(waId, body);
  if (!sent) {
    return {
      ok: false,
      error:
        "WhatsApp send failed — the free 24h reply window may have closed, or the token/number is misconfigured.",
    };
  }
  await appendOutbound(waId, body);
  return { ok: true };
}

/** Pause (take over) or resume (hand back to bot) for one customer. */
export async function setWaPaused(waId: string, paused: boolean): Promise<{ ok: true }> {
  await requireAdmin();
  await setPaused(waId, paused);
  return { ok: true };
}
