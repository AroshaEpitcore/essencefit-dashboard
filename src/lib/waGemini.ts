/*
 * Minimal Gemini (Google AI Studio) client — the AI provider for the WhatsApp
 * bot (Phase 2b). Uses the REST API directly (no SDK dependency).
 *
 * Provider-swappable by design: the bot only calls `generateReply(...)`. To move
 * to Claude later, add a sibling module with the same signature and switch the
 * import in waAgent.ts — no other code changes. (See memory: Claude is the
 * documented fallback if Gemini's Singlish quality disappoints.)
 *
 * Env:
 *   GEMINI_API_KEY  — free key from https://aistudio.google.com/api-keys
 *   GEMINI_MODEL    — (optional) override the model name
 */

// `ts` (ISO timestamp) is added on new turns so the admin inbox can show message
// times; it's optional — older stored turns don't have it. `media` carries an
// inbound WhatsApp media reference (image/doc/etc.) so the inbox can display it
// via the media proxy. AI providers only read role/text, so the extra fields are
// harmless to them.
// `id` = an inbound WhatsApp media id (shown via the media proxy); `url` = a
// public image URL the bot/owner SENT (shown directly). One of the two is set.
// `kind` lets the inbox render it right (image/voice/video/document).
export type ChatMediaKind = "image" | "audio" | "video" | "document" | "sticker";
export type ChatMedia = {
  id?: string;
  url?: string;
  mime?: string;
  caption?: string;
  kind?: ChatMediaKind;
};
export type WaStatus = "sent" | "delivered" | "read" | "failed";
export type ChatTurn = {
  role: "user" | "model";
  text: string;
  ts?: string;
  media?: ChatMedia;
  wamid?: string; // WhatsApp message id of an outbound turn (for delivery/read status)
  status?: WaStatus; // delivery status of an outbound turn
  error?: string; // WhatsApp's failure reason when status === "failed"
};

/*
 * System prompt — either a plain string, or a split into a large STATIC prefix
 * (identical every turn → the provider's prompt cache can serve it) plus a small
 * DYNAMIC tail (per-message context: customer name, resolved product, live
 * stock). Claude places a cache breakpoint at the end of `cacheable`; providers
 * without caching just concatenate the two. See waClaude.toSystem.
 */
export type SystemPrompt = string | { cacheable: string; dynamic?: string };

/** Flattens a SystemPrompt to one string (for providers without prompt caching). */
export function systemPromptText(system: SystemPrompt): string {
  if (typeof system === "string") return system;
  return [system.cacheable, system.dynamic].filter(Boolean).join("\n");
}

// GEMINI_MODEL may be a comma-separated list — tried in order. Keep this SHORT:
// a big list multiplies calls per message and burns the free-tier quota faster
// (that's what caused 429s during testing). Lite first (more free headroom),
// then the full model. Override via the GEMINI_MODEL env var.
const MODELS = (process.env.GEMINI_MODEL || "gemini-3.8-flash-lite,gemini-3.8-flash")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Returns the model's reply text, or null if the AI is unavailable — callers
 * fall back to the deterministic 2a path so the bot never goes silent.
 *
 * Resilience: 429/503 are transient ("high demand"), so we retry with short
 * backoff; a 404 means the model name is wrong, so we skip to the next model.
 */
export async function generateReply(
  system: SystemPrompt,
  history: ChatTurn[],
  userText: string
): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;

  const body = JSON.stringify({
    system_instruction: { parts: [{ text: systemPromptText(system) }] },
    contents: [
      ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
      { role: "user", parts: [{ text: userText }] },
    ],
    generationConfig: { temperature: 0.4, maxOutputTokens: 600 },
  });

  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const outcome = await callModel(model, key, body);
      if (outcome.kind === "ok") return outcome.text;
      // 429 = quota exhausted account-wide — retrying or trying other models
      // just burns more quota, so stop immediately and fall back to 2a.
      if (outcome.kind === "quota") return null;
      if (outcome.kind === "retry" && attempt === 0) {
        await sleep(350); // brief, for transient 503 / network blips only
        continue;
      }
      break; // non-retryable (or retried once) → try next model
    }
  }
  return null;
}

type CallOutcome =
  | { kind: "ok"; text: string | null }
  | { kind: "retry" } // transient (503 / network) — worth one quick retry
  | { kind: "quota" } // 429 — free-tier quota hit; stop, don't waste more calls
  | { kind: "fail" }; // e.g. 404 bad model name — try the next model

async function callModel(model: string, key: string, body: string): Promise<CallOutcome> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body }
    );

    if (res.ok) {
      const json = (await res.json()) as GeminiResponse;
      const parts = json?.candidates?.[0]?.content?.parts ?? [];
      const text = parts.map((p) => p.text ?? "").join("").trim();
      return { kind: "ok", text: text || null };
    }

    const detail = await res.text().catch(() => "");
    console.error(`[wa/gemini] ${model} ${res.status}: ${detail.slice(0, 200)}`);
    if (res.status === 429) return { kind: "quota" };
    if (res.status === 503) return { kind: "retry" };
    return { kind: "fail" };
  } catch (err) {
    console.error(`[wa/gemini] ${model} fetch failed:`, err);
    return { kind: "retry" };
  }
}

type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
};
