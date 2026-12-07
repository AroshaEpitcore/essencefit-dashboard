/*
 * Telegram owner alerts — a free way to get a phone push when the WhatsApp bot
 * hands off to a human or collects a new order. Reply-only safe: this only sends
 * TO the owner's own Telegram chat via a bot the owner creates.
 *
 * Config (Vercel env):
 *   TELEGRAM_BOT_TOKEN  — from @BotFather after /newbot
 *   TELEGRAM_CHAT_ID    — the owner's chat id (comma-separate for several people)
 *
 * Unset → sends are skipped silently. Every failure is caught and logged, never
 * thrown, so a bad token / Telegram outage can never break order flow or the bot.
 */

export function telegramConfigured(): boolean {
  return !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

/** Send an HTML message to every configured chat id. Best-effort, never throws. */
export async function sendTelegramMessage(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatIds = (process.env.TELEGRAM_CHAT_ID || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!token || chatIds.length === 0) return;

  for (const chatId of chatIds) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
        // Don't let a slow Telegram API hold up the webhook/action response.
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        console.error("[telegram] send failed", res.status, await res.text().catch(() => ""));
      }
    } catch (err) {
      console.error("[telegram] send error", err);
    }
  }
}
