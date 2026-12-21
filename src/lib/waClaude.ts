import Anthropic from "@anthropic-ai/sdk";
import type { ChatTurn, SystemPrompt } from "@/lib/waGemini";

/*
 * Claude (Anthropic) provider for the WhatsApp bot — same generateReply()
 * signature as waGemini, so waAi.ts can pick either. Uses the official SDK,
 * which auto-retries 429/5xx with backoff (no hand-rolled retry needed) and
 * has far higher availability than Gemini's free tier.
 *
 * Env:
 *   ANTHROPIC_API_KEY — the pay-per-use key from platform.claude.com
 *   CLAUDE_MODEL      — (optional) override the model id
 *
 * Default model: Claude Haiku 5.5 — cheapest tier ($0.10/$0.50 per MTok),
 * built for high-volume low-latency chat/routing. Overridable if the id ever
 * changes (a wrong id just 404s → we return null → the bot falls back to 2a).
 */

const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-5-5";

// Single client; reads ANTHROPIC_API_KEY from the environment. More retries +
// a generous timeout so transient 429/5xx don't drop us to the 2a fallback.
let client: Anthropic | null = null;
function getClient(): Anthropic | null {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (!client) client = new Anthropic({ maxRetries: 4, timeout: 30_000 });
  return client;
}

/**
 * Returns the model's reply text, or null if the AI is unavailable (no key,
 * API error, empty response) — callers fall back to the deterministic 2a path.
 */
/*
 * Turns our SystemPrompt into Anthropic's `system` field. For the split form we
 * emit two text blocks and mark the STATIC one with cache_control: ephemeral —
 * that block is byte-identical across every customer and turn, so Anthropic
 * serves it from the prompt cache (~0.1× input cost, lower latency) instead of
 * re-processing ~all the instructions each message. The dynamic tail (name,
 * product, live stock) sits after the breakpoint and is never cached.
 * NOTE: caching only engages when the static prefix meets the model's minimum
 * (~4096 tokens for the Haiku/Opus tiers); below that it silently no-ops (no
 * error, no write premium) — so this is safe even if the prefix is short.
 */
function toSystem(system: SystemPrompt): string | Anthropic.TextBlockParam[] {
  if (typeof system === "string") return system;
  const blocks: Anthropic.TextBlockParam[] = [
    { type: "text", text: system.cacheable, cache_control: { type: "ephemeral" } },
  ];
  if (system.dynamic && system.dynamic.trim()) {
    blocks.push({ type: "text", text: system.dynamic });
  }
  return blocks;
}

export async function generateReply(
  system: SystemPrompt,
  history: ChatTurn[],
  userText: string
): Promise<string | null> {
  const anthropic = getClient();
  if (!anthropic) return null;

  try {
    const res = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 1500, // Sinhala is token-heavy; avoids mid-message truncation
      system: toSystem(system),
      messages: [
        // Our ChatTurn uses "user"/"model"; Anthropic uses "user"/"assistant".
        ...history.map((h) => ({
          role: h.role === "model" ? ("assistant" as const) : ("user" as const),
          content: h.text,
        })),
        { role: "user" as const, content: userText },
      ],
    });

    // Prompt-cache visibility: cacheRead>0 means the static system block was
    // served from cache (~0.1× input cost); cacheWrite>0 is a cold write (first
    // call, or after the 5-min TTL / a prompt edit). If cacheRead stays 0 across
    // back-to-back messages, the cache isn't engaging.
    const u = res.usage;
    console.log(
      `[wa/claude] usage in=${u.input_tokens} cacheRead=${u.cache_read_input_tokens ?? 0} ` +
        `cacheWrite=${u.cache_creation_input_tokens ?? 0} out=${u.output_tokens}`
    );

    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    return text || null;
  } catch (err) {
    console.error("[wa/claude] request failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
