import { sendOrderNotification } from "@/lib/orderNotify";

/*
 * Owner alert when a WhatsApp customer needs a human (the bot pauses and hands
 * off). Reuses the Resend order-notification pipeline, so it goes to the store's
 * configured notification email and links into the admin inbox. Reason-aware
 * copy so the subject line tells the owner why. Fire-and-forget (never throws).
 */

const REASONS: Record<string, { subject: string; heading: string }> = {
  customization: {
    subject: "WhatsApp: customization inquiry needs you",
    heading: "Customization / print inquiry 🎨",
  },
  support: {
    subject: "WhatsApp: customer wants a human",
    heading: "Customer needs manual support 🙋",
  },
  wholesale: {
    subject: "WhatsApp: wholesale / bulk inquiry needs you",
    heading: "Wholesale / bulk order inquiry 📦",
  },
  complaint: {
    subject: "WhatsApp: complaint / return needs you",
    heading: "Complaint / return 🛠️",
  },
  image: {
    subject: "WhatsApp: customer sent an image",
    heading: "Customer sent an image 📷",
  },
  delivery: {
    subject: "WhatsApp: delivery-time / order-status inquiry",
    heading: "Delivery time / order status inquiry 🚚",
  },
  restricted: {
    subject: "WhatsApp: restricted (RTO) customer tried to order",
    heading: "Restricted customer tried to order 🚫",
  },
};

export async function notifyHumanHandoff(input: {
  waId: string;
  profileName?: string | null;
  reason: string;
  lastText?: string | null;
  // false = an early heads-up where the bot is STILL chatting (gathering the
  // design); defaults to paused (the bot has stopped and a human must reply).
  paused?: boolean;
}): Promise<void> {
  const r =
    REASONS[input.reason] ?? {
      subject: "WhatsApp: customer needs you",
      heading: "Customer needs a human 🙋",
    };
  const status =
    input.paused === false
      ? "Bot status: still chatting with them — open the inbox to take over"
      : "Bot status: paused — reply in the inbox";
  await sendOrderNotification({
    subject: r.subject,
    heading: r.heading,
    lines: [
      `Customer: ${input.profileName || input.waId}`,
      `WhatsApp: +${input.waId}`,
      ...(input.lastText ? [`Message: ${input.lastText}`] : []),
      status,
    ],
    adminPath: "/wa-inbox",
    telegram: true, // phone push for handoffs
  });
}
