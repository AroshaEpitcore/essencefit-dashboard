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
  complaint: {
    subject: "WhatsApp: complaint / return needs you",
    heading: "Complaint / return 🛠️",
  },
  image: {
    subject: "WhatsApp: customer sent an image",
    heading: "Customer sent an image 📷",
  },
};

export async function notifyHumanHandoff(input: {
  waId: string;
  profileName?: string | null;
  reason: string;
  lastText?: string | null;
}): Promise<void> {
  const r =
    REASONS[input.reason] ?? {
      subject: "WhatsApp: customer needs you",
      heading: "Customer needs a human 🙋",
    };
  await sendOrderNotification({
    subject: r.subject,
    heading: r.heading,
    lines: [
      `Customer: ${input.profileName || input.waId}`,
      `WhatsApp: +${input.waId}`,
      ...(input.lastText ? [`Message: ${input.lastText}`] : []),
      "Bot status: paused — reply in the inbox",
    ],
    adminPath: "/wa-inbox",
  });
}
