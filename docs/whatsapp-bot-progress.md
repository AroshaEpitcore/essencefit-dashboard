# WhatsApp AI Bot — Progress Tracker

Auto-handle Meta-ad WhatsApp inquiries 24/7: FAQs, stock/price/colour answers, and order capture.
Last updated: **2026-11-27**

---

## Status: 🟢 LIVE on the real number (reply-only, free)

The bot is live on the **production number** and replying in real time. It is **reply-only** (answers customers who message first) — no marketing/proactive messages — so all chats are **free** on WhatsApp's side. Only ongoing cost ≈ **Rs 1/month** (Claude API).

> The "Missing valid payment method" banner is **expected and harmless** — it only blocks business-initiated messaging, which we don't use. **No payment method needed.**

## Key references

| Thing | Value |
|---|---|
| Meta app | "EssenceFit", App ID `1117599673835710` |
| **LIVE number** | **+94 75 149 8119** (Phone Number ID `1391856490688836`) |
| **LIVE WABA** | `2338374326942425` (display name "Essence Fit", tier 250 customers/24hr) |
| System User | "EssenceFit Bot" (ID `61596811856215`) — full access to the live WABA |
| Test number (old) | +1 555 169 0011 (`1396464750225919`) — *replaced; was rate-limited/throttled* |
| Old test WABA | `2155106741748530` |
| Webhook URL | `https://essencefit.lk/api/wa/webhook` |
| Webhook code | `src/app/api/wa/webhook/route.ts` |
| Owner test phone | `94762946381` (0762946381) |
| Bot number strategy | NEW/second number for bot; current number stays manual |
| Expected volume | ~1,000 ad messages/month (~200/week) |

### Env vars (Vercel)
- `WHATSAPP_VERIFY_TOKEN` — handshake secret (matches Meta's "Verify token" box)
- `WHATSAPP_TOKEN` — **permanent System User token** ("EssenceFit Bot", never expires) ✅
- `WHATSAPP_PHONE_NUMBER_ID` — `1391856490688836` (LIVE number; was `1396464750225919` test)
- `WHATSAPP_APP_SECRET` — (optional) verifies Meta's signature; skipped if unset
- `WHATSAPP_GRAPH_VERSION` — (optional) defaults to `v21.0`
- `ANTHROPIC_API_KEY` — ✅ **SET (current provider)** — pay-per-use Claude key from platform.claude.com. Powers the bot via **Claude Haiku 5.5** (cheapest tier, ~Rs 0.25–1/month at this volume, reliable — no free-tier quota walls).
- `CLAUDE_MODEL` — (optional) override the Claude model id; defaults to `claude-haiku-5-5`.
- `GEMINI_API_KEY` — *free-tier fallback, not primary.* Still wired (`waGemini.ts`); used only if `ANTHROPIC_API_KEY` is unset. Hit free-tier 429/503 limits in testing — the reason we moved to Claude.
- `GEMINI_MODEL` — (optional) Gemini model override.

> **Provider decision (2026-11-25):** switched Phase 2b from Gemini to **Claude Haiku 5.5**. Gemini's free tier worked in code but kept hitting 503 (overload) then 429 (daily quota) — unreliable for a real bot. Claude Haiku 5.5 is dirt-cheap at this volume and reliable. The AI layer is provider-swappable via `src/lib/waAi.ts` (picks Claude if `ANTHROPIC_API_KEY` set, else Gemini), so switching back is an env change.

---

## Phase 0 — Meta setup & proof of life ✅ DONE

- [x] Meta Developer app exists (WhatsApp + Webhooks products added)
- [x] Claimed free test number; fixed 131000 / missing-permissions error
- [x] Sent a template message, got `status=delivered` to a verified SL recipient
- [x] Confirmed cost model: inbound ad flow ≈ Rs 0 (72h free window); only proactive templates are paid (~Rs 6–15 each)

## Phase 1 — Webhook + auto-reply ✅ DONE & PROVEN

- [x] Built `route.ts`: GET verify handshake + POST handler (canned text reply)
- [x] Optional `X-Hub-Signature-256` verification
- [x] Deployed to production, merged to `main` (merge commit `1c5edc1`)
- [x] Meta Configuration: Callback URL + verify token saved (green), subscribed to `messages` (v27.0)
- [x] App switched to **Live** mode (needed Privacy Policy URL → used `https://essencefit.lk/privacy-policy`)
- [x] **Root-cause fix for "no real inbound"**: subscribed app to WABA via `POST /{2155106741748530}/subscribed_apps` → `{"success":true}`. Real "hi" now triggers the auto-reply.
- [x] **Permanent System User token** created ("EssenceFit Bot", Full control, perms `whatsapp_business_messaging` + `whatsapp_business_management`, expiration **Never**). Set as `WHATSAPP_TOKEN` in Vercel + redeployed; reply still works → no token-expiry risk.

**Known non-issue:** `feat/whatsapp-webhook` preview build FAILS (no `DATABASE_URL` in Preview env → `/about` + promos prerender ECONNREFUSED 5432). Harmless — production is fine.

---

## Phase 2 — Make it smart (in progress)

- [x] **2a. Live-stock reply (no AI key needed)** ✅ DONE 2026-11-23
  - [x] Pulled the stock query out from behind `requireAdmin()` into `src/lib/waStock.ts` (`getSizesWithColorsForCategory`, `getStockBySize`); admin `getSizesWithColors` now reuses it
  - [x] Webhook detects a bare size (`30/32/34/36`, `S/M/L/XL/XXL/3XL`, word forms `Small/Medium/Large`) → `getStockBySize` → replies with live colours + qty grouped by product
  - [x] **Size-alias normalisation**: catalog stores both `M` & `Medium`, `3XL` & `XXXL` as separate rows → `expandSizeAliases` matches all variants case-insensitively so no stock is silently missed
  - [x] Industry touches: webhook **de-dupe** by message id (Meta re-delivers), **read receipts** (blue ticks), graceful error replies
  - [x] Verified end-to-end against live DB (read-only single query): `L`→15 rows, `30`→Corduroy Shorts ×5 colours, `3XL`→Plain Skinner
  - **Known limitation (ok for MVP):** a common size like `M` returns ALL products in that size (wall of text). Phase 2b will scope to one product (via the ad referral / conversation). ← *this is the owner's #1 ask*
  - Supabase pooler: bot shares the same pooled `getDb()` — no new connection path (see memory `dont-load-test-live-db`)
  - **DEPLOYED to production 2026-11-24** (commits `7f722cd` feat + `b20251e` chore → `main`; Vercel deploy `success`). Verified: `tsc` clean, 31/31 unit tests pass, live dry-run correct, webhook GET handshake 403 on prod. **Real end-to-end test:** message `30` to the test number +1 555 169 0011 → expect live Corduroy Shorts colours.
- [x] **2b. AI layer — Gemini (provider-swappable; Claude = fallback)** BUILT 2026-11-25
  - [x] `GEMINI_API_KEY` added to Vercel (free AI Studio key)
  - [x] Provider adapter: `src/lib/waGemini.ts` (`generateReply`, model `gemini-2.0-flash`, env-overridable `GEMINI_MODEL`); Claude swaps in behind the same signature
  - [x] **Conversation memory**: `wa_conversations` table + `src/lib/waConvo.ts` (remembers ad product, honorific, profile name, last 12 turns) — migration `db/pg/patches/2026-11-25-wa-conversations.sql` (applied to prod)
  - [x] **Brain**: `src/lib/waAgent.ts` — grounds Gemini with the live catalog + real stock for any size mentioned, so it never invents numbers; scopes to the ad's product; **falls back to 2a** if the AI is unavailable (bot never goes silent)
  - [x] **Product scoping** — ad `referral` captured on first inbound, matched to a catalog product; AI answers for that product and offers others on request
  - [x] **Send images** — AI emits `[[IMG:size-chart]]` / `[[IMG:colours]]` → bot sends the public images at `essencefit.lk/wa/*` (parser `parseImageTags`, unit-tested)
  - [x] **Honorifics (sir/miss/dear)** — profile name passed to the AI; instructed man→sir, lady→miss, **unknown→dear**
  - [x] `tsc` clean, **34/34 unit tests pass**, production build green
  - [ ] **Pilot-validate Singlish quality on real messages** (do after deploy — message the bot)
  - [x] *Enhancement:* per-product photos via `products.imageurl` ✅ DONE 2026-12-07 — when a customer **explicitly asks to see a product** that has no curated `/wa/` colour image (the T-shirts, Plain Skinner, Oversized…), the bot now sends the product's real photo (`getProductPhotoUrl` = `products.imageurl` → first `productimages` row). Explicit-ask only (never auto/proactive); the curated shorts (Corduroy/CK/Ceylon/Eddie) are unchanged.
  - [x] **Images sent once, not repeatedly** ✅ DONE 2026-12-01 — track `sent_images` per conversation (migration `2026-12-01-wa-sent-images.sql`); bot-initiated photo/chart/colour sends happen ONCE, but an explicit customer request re-sends (even same words). Tightened `detectImageRequest` so stating a colour/size while ordering ("black colour ekak", "size eka 34") no longer re-triggers an image.
- [x] **2c. Order placement — bot collects, human places** ✅ DONE (commit `cec2183`, refined since)
  - [x] Decided: v1 **collects** the order (no stock touched) and hands to a human — owner places it with one click. Safer than auto-placing.
  - [x] AI emits `[[ORDER:{items,name,address,phone}]]` once it has product+size+colour+qty + details → `savePendingOrder` resolves variants/prices and writes `wa_pending_orders` (migration `db/pg/patches/2026-11-26-wa-pending-orders.sql`, applied to prod)
  - [x] Admin **/wa-orders** page: shows name, phone, full address, line items (with low-stock / no-match flags), subtotal + delivery + total, and **Create order** (runs real `createOrder` → `fn_available_qty`/`deduct_stock`) / **Reject** buttons
  - [x] **Dedup fix (2026-11-30):** one ACTIVE pending order per customer — `savePendingOrder` now upserts the latest un-placed row for a `wa_id` instead of inserting a new card every time the AI re-emits the order tag (was creating duplicate admin cards / double-place risk). Verified against live data: 15 complete orders already collected.
  - [x] *Owner notification* when a new pending order lands ✅ DONE 2026-11-30 (see "What's left")
- [x] **2d. Singlish comprehension guide** ✅ DONE 2026-11-30
  - [x] Owner's Sinhala/Singlish/English understanding guide baked into the system prompt ("SINGLISH / SINHALA COMPREHENSION" block) + colour/quantity detectors; full reference kept at `docs/singlish-guide.md`

---

## What's left (as of 2026-11-27)

**For going fully live (no cost):**
- [ ] **Business Verification** (Meta) — FREE; only to lift the 250/day limit as you grow. Business Settings → Security Center → Start Verification.
- [ ] **Point Meta ads** (Facebook/Instagram Click-to-WhatsApp) to the new number +94 75 149 8119
- [ ] **Profile picture + business info** — set in WhatsApp Manager → Phone numbers → Essence Fit → Profile (logo ≥192×192; about, address, website essencefit.lk, hours)

**Optional / nice-to-have:**
- [x] **Manual-reply inbox** ✅ DONE 2026-11-30 (`/wa-inbox`). Lists conversations (from `wa_conversations`), shows the thread, lets the owner reply by hand, and a **Take over / Resume** toggle sets `paused` so the webhook stops auto-replying for that customer (migration `db/pg/patches/2026-11-30-wa-conversations-paused.sql`). Senders shared via `src/lib/waSend.ts`. All replies are inside the 24h window → **free**.
- [x] **Customer order-confirmation** ✅ DONE 2026-11-30 — clicking **Create order** on `/wa-orders` now WhatsApps the customer an itemised confirmation (free 24h-window reply, best-effort).
- [x] **Owner notification** ✅ DONE 2026-11-30 — a new pending order emails the owner (`sendOrderNotification` → store's notification email, links to `/wa-orders`). Fires only on a genuinely NEW order, not on the dedup re-save.
- [x] **Customization → human handoff** ✅ DONE 2026-11-30 — the bot recognises custom-print/DTF/logo/design intent (Singlish guide in `docs/customization-singlish-guide.md`, baked into the prompt), helps gather the request but NEVER quotes a custom price; when it's quote time it emits `[[HANDOFF:customization]]` → bot pauses for that customer + owner emailed to pick it up in `/wa-inbox`.
- [x] **General "needs a human" handoff** ✅ DONE 2026-11-30 — any manual-support case now reaches the owner: a deterministic `detectHumanRequest` (agent/complaint/return/refund/"call karanna"/"kenek ekka katha") AND the AI's `[[HANDOFF:support]]` (incl. the bot proactively asking "connect a team member?" when stuck) AND any inbound image → pause the bot + email the owner (`notifyHumanHandoff`, reason-aware copy → `/wa-inbox`). Previously only customization + new-orders pushed an alert.
- [x] **Customization early heads-up** ✅ DONE 2026-11-30 — the moment customization/print/DTF/logo is mentioned (`detectCustomizationIntent`), the owner gets an email so they can jump in, but the bot does NOT pause — it keeps gathering the design that turn. De-duped to the FIRST mention per conversation (history scan). The later quote-time `[[HANDOFF:customization]]` still pauses + emails. Email copy says "bot still chatting" vs "paused" accordingly.
- [ ] **Better Singlish**: one-line switch `CLAUDE_MODEL=claude-sonnet-5` in Vercel if Haiku isn't good enough
- [x] Add success-path logging to the webhook ✅ DONE 2026-11-30 (logs every handled inbound + outcome: AI reply, 2a fallback, paused-store, media, non-text)
- [x] **Inbound media capture** ✅ DONE 2026-11-30 — customer images/docs (designs, payment slips) are stored to the conversation and shown in `/wa-inbox` via an admin-gated proxy `GET /api/wa/media/[id]` (WhatsApp media is token-gated + short-lived, so it must proxy). Previously these were dropped with a canned reply.
- [x] **Inbox timestamps + live refresh** ✅ DONE 2026-11-30 — per-message times in the thread, last-activity age + a green "new" dot in the list, 15s silent auto-poll + refresh on tab focus.
- [x] **Inbox images (see + send)** ✅ DONE 2026-12-01 — bot-sent images recorded + shown in the thread; owner can send images via quick-send presets, a pasted URL, or **upload from computer/phone** (uploaded straight to WhatsApp's media API, auto-shrunk <5MB).
- [x] **Delivery / read receipts** ✅ DONE 2026-12-01 — outbound messages store their WhatsApp message id; status webhooks update sent→delivered→read; the inbox shows ✓ / ✓✓ / blue ✓✓ (✗ on failure) on the bot's and owner's messages.
- [x] **Size-based pricing** ✅ DONE 2026-12-01 — bot quotes the real per-size price from the DB (`getProductStockText` includes Rs/size); Corduroy 28–36 = 1,500, 38/40 = 1,650.

- [x] **Ad campaign control** ✅ DONE 2026-12-01 — admin `/wa-campaigns`: pick a product + window (Today / This week / custom). The bot uses the currently-active campaign product (`wa_campaigns`, migration `2026-12-01-wa-campaigns.sql`) as its DEFAULT when a chat has no other signal (no referral, no product mentioned, no prior context), and the prompt tells the AI what's being advertised. Priority: customer's words > prior context > ad referral > running campaign.

**Decided — not needed:**
- ✅ No marketing/proactive messages → bot is reply-only → **no payment method needed** (banner is harmless).

## Reference artifacts
- English build guide: https://claude.ai/code/artifact/2fd2e3b4-75c6-43b8-8b12-5a414a5291f9
- Sinhala build guide: https://claude.ai/code/artifact/0b37013b-852a-4e51-b1c0-ca3bfebd6cd5
