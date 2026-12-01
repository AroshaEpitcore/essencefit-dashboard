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

/** Send a plain text message. Returns true on success. */
export async function sendWhatsAppText(to: string, body: string): Promise<boolean> {
  const c = creds();
  if (!c) return false;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body } }),
      }
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error(`[waSend] text failed ${res.status}: ${detail}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[waSend] text error:", err);
    return false;
  }
}

/** Send an image by public URL (size chart / colours / product photo). */
export async function sendWhatsAppImage(to: string, link: string): Promise<boolean> {
  const c = creds();
  if (!c) return false;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "image", image: { link } }),
      }
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error(`[waSend] image failed ${res.status}: ${detail}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[waSend] image error:", err);
    return false;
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

/** Send a previously-uploaded image by its WhatsApp media id. */
export async function sendWhatsAppImageById(to: string, mediaId: string): Promise<boolean> {
  const c = creds();
  if (!c) return false;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH_VERSION}/${c.phoneNumberId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", to, type: "image", image: { id: mediaId } }),
      }
    );
    if (!res.ok) {
      console.error(`[waSend] image(id) send failed ${res.status}: ${await res.text().catch(() => "")}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[waSend] image(id) send error:", err);
    return false;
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
