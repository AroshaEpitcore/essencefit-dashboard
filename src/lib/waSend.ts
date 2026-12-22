/*
 * WhatsApp Cloud API senders, shared by the webhook (bot replies) and the admin
 * (order confirmations, manual inbox replies). All of these are REPLIES inside
 * WhatsApp's 24-hour customer-service window, so they are FREE — no message
 * templates, no payment method needed (see docs/whatsapp-bot-progress.md).
 *
 * Every send is best-effort: it logs and resolves on failure so a Graph API
 * hiccup never throws into an order placement or a webhook 200.
 */

const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || "v21.0";

function creds(): { token: string; phoneNumberId: string } | null {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    console.error("[waSend] missing WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID");
    return null;
  }
  return { token, phoneNumberId };
}

// Parse the Graph API message id from a send response (null on any failure).
async function readWamid(res: Response, label: string): Promise<string | null> {
  if (!res.ok) {
    console.error(`[waSend] ${label} failed ${res.status}: ${await res.text().catch(() => "")}`);
    return null;
  }
  try {
    const j = (await res.json()) as { messages?: { id?: string }[] };
    return j.messages?.[0]?.id ?? "sent"; // id normally present; fall back to a truthy marker
  } catch {
    return "sent";
  }
}

/** Send a plain text message. Returns the WhatsApp message id (truthy) or null.
 *  Pass `replyToMessageId` (an inbound wamid) to send it as a quoted reply —
 *  the customer sees their message quoted above ours, like a human replying. */
export async function sendWhatsAppText(
  to: string,
  body: string,
  replyToMessageId?: string | null
): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const payload: Record<string, unknown> = {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body },
    };
    if (replyToMessageId) payload.context = { message_id: replyToMessageId };
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    return readWamid(res, "text");
  } catch (err) {
    console.error("[waSend] text error:", err);
    return null;
  }
}

/** React to a customer's message with an emoji (👍 ❤️ …). Pass the INBOUND
 *  message id; an empty emoji string removes a previous reaction. Best-effort. */
export async function sendWhatsAppReaction(
  to: string,
  messageId: string,
  emoji: string
): Promise<void> {
  const c = creds();
  if (!c) return;
  try {
    await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "reaction",
        reaction: { message_id: messageId, emoji },
      }),
    });
  } catch (err) {
    console.error("[waSend] reaction failed:", err);
  }
}

/** Send an image by public URL. Returns the WhatsApp message id (truthy) or null. */
export async function sendWhatsAppImage(to: string, link: string): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "image", image: { link } }),
      }
    );
    return readWamid(res, "image");
  } catch (err) {
    console.error("[waSend] image error:", err);
    return null;
  }
}

/** Upload image bytes to WhatsApp's media store → returns a media id (or null).
 *  Lets the owner send a device photo without any public URL / file hosting. */
export async function uploadWhatsAppMedia(
  bytes: Buffer,
  mime: string,
  filename: string
): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mime);
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), filename);
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/media`,
      { method: "POST", headers: { Authorization: `Bearer ${c.token}` }, body: form }
    );
    if (!res.ok) {
      console.error(`[waSend] media upload failed ${res.status}: ${await res.text().catch(() => "")}`);
      return null;
    }
    const j = (await res.json()) as { id?: string };
    return j.id ?? null;
  } catch (err) {
    console.error("[waSend] media upload error:", err);
    return null;
  }
}

/** Send a previously-uploaded image by its media id. Returns the message id or null. */
export async function sendWhatsAppImageById(to: string, mediaId: string): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "image", image: { id: mediaId } }),
      }
    );
    return readWamid(res, "image(id)");
  } catch (err) {
    console.error("[waSend] image(id) send error:", err);
    return null;
  }
}

/** Send an audio/voice message by public URL. The audio object takes no caption.
 *  WhatsApp accepts audio/aac, audio/amr, audio/mpeg, audio/mp4, audio/ogg(opus).
 *  Returns the WhatsApp message id (truthy) or null. */
export async function sendWhatsAppAudio(to: string, link: string): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "audio", audio: { link } }),
      }
    );
    return readWamid(res, "audio");
  } catch (err) {
    console.error("[waSend] audio error:", err);
    return null;
  }
}

/** Send a previously-uploaded audio clip by its media id (owner-recorded voice
 *  note). Returns the message id or null. */
export async function sendWhatsAppAudioById(to: string, mediaId: string): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "audio", audio: { id: mediaId } }),
      }
    );
    return readWamid(res, "audio(id)");
  } catch (err) {
    console.error("[waSend] audio(id) send error:", err);
    return null;
  }
}

/** Send a previously-uploaded document (e.g. a PDF invoice) by its media id.
 *  Returns the WhatsApp message id or null. */
export async function sendWhatsAppDocumentById(
  to: string,
  mediaId: string,
  filename: string,
  caption?: string
): Promise<string | null> {
  const c = creds();
  if (!c) return null;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "document",
          document: { id: mediaId, filename, ...(caption ? { caption } : {}) },
        }),
      }
    );
    return readWamid(res, "document(id)");
  } catch (err) {
    console.error("[waSend] document(id) send error:", err);
    return null;
  }
}

/** Mark an inbound message as read (blue ticks). Best-effort, non-blocking. */
export async function markWhatsAppRead(messageId: string): Promise<void> {
  const c = creds();
  if (!c) return;
  try {
    await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: messageId }),
    });
  } catch (err) {
    console.error("[waSend] markRead failed:", err);
  }
}

/** Show a "typing…" indicator to the customer (WhatsApp Cloud API). It also marks
 *  the inbound message read, and auto-clears when we send our reply or after ~25s.
 *  Pass the INBOUND message id. Best-effort — a failure never blocks the reply.
 *  (Older Graph versions ignore `typing_indicator` and just mark read — safe.) */
export async function sendTypingIndicator(messageId: string): Promise<void> {
  const c = creds();
  if (!c) return;
  try {
    await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: { type: "text" },
      }),
    });
  } catch (err) {
    console.error("[waSend] typing indicator failed:", err);
  }
}
