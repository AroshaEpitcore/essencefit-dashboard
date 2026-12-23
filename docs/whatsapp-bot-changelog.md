# WhatsApp AI Bot — Changelog

Versioned history of the EssenceFit WhatsApp bot (`src/app/api/wa/*`, `src/lib/wa*`, `/wa-inbox`, `/wa-orders`, `/wa-campaigns`, `/wa-analytics`).

- **Status:** 🟢 LIVE on +94 75 149 8119 — reply-only (free, inside the 24h window).
- **Provider:** Claude Haiku 5.5 (`ANTHROPIC_API_KEY`), Gemini wired as fallback.
- **Current version:** `v0.19.9`
- **Last updated:** 2026-12-23

Versioning: `0.MINOR.PATCH`. A MINOR bump = a day's batch of meaningful changes; the bot is pre-1.0 while it's still being tuned on real traffic. Companion docs: [whatsapp-bot-progress.md](whatsapp-bot-progress.md) (phase tracker), [singlish-guide.md](singlish-guide.md), [customization-singlish-guide.md](customization-singlish-guide.md).

---

## v0.19.9 — 2026-12-23 — R2 large-image upload fix + 8 GB cap + /wa-images auto-recover

- [x] **Fix: large images failed to upload to R2 (500), small ones worked** — root cause: R2/S3 PUT requires a `Content-Length` header, but Vercel's `undici` fetch streams larger `Uint8Array` bodies with chunked transfer-encoding and drops `Content-Length`, so R2 rejected them with **411 MissingContentLength**. `uploadToR2` now sets `Content-Length` explicitly, so uploads of any size succeed. (Found by surfacing the real R2 error from production — not a stale tab or a bad image.) (`r2.ts`)
- [x] **8 GB storage cap** — `/api/upload` sums the R2 bucket size (S3 `ListObjectsV2`, 60 s cached) and refuses new uploads with a 507 once it reaches the cap, so storage can't run away. Cap is `R2_STORAGE_CAP_GB` (default 8). The size check is fail-open (a list error never blocks a legit upload). (`r2.ts` `r2BucketBytes`/`r2NoteUploaded`, `api/upload/route.ts`)
- [x] **`/wa-images` auto-recover guard** — after a deploy, a stale tab's server-action calls 404 (the action IDs changed), which showed as repeated failures. The page now reloads ONCE after 3 consecutive action failures (60 s sessionStorage guard against a reload loop), mirroring `/wa-inbox`. (`wa-images/page.tsx`)

## v0.19.8 — 2026-12-23 — Image hosting moved to Cloudflare R2 (free egress)

- [x] **Uploads now go to Cloudflare R2** (S3-compatible, FREE egress) instead of Supabase Storage, which was returning **402 Payment Required** (bandwidth cap) and breaking all images (bot + website). New `src/lib/r2.ts` (`uploadToR2`, `r2Configured`) via `aws4fetch`; `/api/upload` switched over, keeping all guards (type/folder allowlist, size caps, WebP compression + 1600px resize). Verified R2 write + public read end-to-end. Needs `R2_*` env vars in Vercel; a one-off migration (Supabase→R2 + DB URL rewrite) runs once Supabase is briefly reachable. (`r2.ts`, `api/upload/route.ts`)

## v0.19.7 — 2026-12-23 — Order flow hardening: no order without details + exact items

- [x] **No order can be created without a delivery address (3 layers)** — the AI sometimes emitted the hidden `[[ORDER]]` tag while still ASKING for details, so a pending order was saved with `address = null` and could be placed. Now: (1) `runAgent` does NOT save a pending order unless the order has a real address; (2) the prompt forbids emitting `[[ORDER]]` until the customer has sent Name + Address + Contact; (3) `placeWaPending` refuses to place an order with no address/phone. (`waAgent.ts`, `wa-orders/actions.ts`)
- [x] **Exact-items rule** — the `[[ORDER]]` items/quantities/colours must EXACTLY match what the customer confirmed (e.g. "2 Black + 2 Pink" → Black qty 2 AND Pink qty 2, never collapsed to "3 Black"). (`waAgent.ts`)

## v0.19.6 — 2026-12-23 — Product-shift size fix + reply cleanup + sales nudges

- [x] **Fix: stale size across a product shift with different size systems** — after CK (letter sizes) a customer said "Maroon codrouy"; the bot carried "XL" into Corduroy (numeric 28–40) and falsely said "Maroon iwarai / size XL okkoma iwarai". The deterministic colour check now only runs when the active size actually belongs to the CURRENT product (validated against that product's live sizes, with alias expansion); otherwise it's skipped and the AI handles it. (`waAgent.ts`)
- [x] **Strip stray ">"** — the model sometimes emitted a markdown blockquote ">"; replies are now cleaned (drop ">"/"#" markers, trim, cap blank lines). (`waAgent.ts` `cleanReply`)
- [x] **Sales & clarity prompt** — product focus on a shift (answer under the NEW product, never reuse the old product's size/stock; ask which product if genuinely unclear), CLOSE THE SALE (once a product+size+colour is confirmed and they show intent, ask for Name/Address/Number instead of "ඕන නම් ganna puluwan"), and WhatsApp READABILITY (short lines, blank line between parts, no dense wall). (`waAgent.ts`)

## v0.19.5 — 2026-12-23 — /wa-images: one-click "Import all from catalog"

- [x] **Import all from catalog** — a top-of-page button pulls catalog images + size charts into bot media for EVERY product and saves in one click. Merges (never wipes curated media): keeps existing collages/colour images/welcome, catalog only fills the gaps. Products with no catalog images are skipped; a toast reports "imported N · skipped M". (`wa-images/actions.ts` `importAllCatalogImages`, `page.tsx`)

## v0.19.4 — 2026-12-23 — /wa-images: "Import from catalog" images

- [x] **Import from catalog** — an "Import from catalog" button per product in `/wa-images` pulls that product's storefront images (`ProductImages`) + size chart (`Products.SizeChartUrl`) and pre-fills the bot-media form: shared (all-colour) images → collages (fallback to the per-colour photos if there are no shared ones), per-colour photos → the specific-colour images, size chart → the chart. The owner reviews and clicks Save. No re-uploading. (`wa-images/actions.ts` `importCatalogImages`, `page.tsx`)

## v0.19.3 — 2026-12-23 — Welcome fires when the customer shifts product

- [x] **Product-shift welcome** — the scripted welcome + size chart + collages used to fire only on the FIRST product (`!prevProductName`), so shifting e.g. CK → Corduroy greeted with nothing. Now it fires on first contact AND whenever the product CHANGES, so the new product's welcome/media is sent on a shift (still skipped if they already gave a size). Fallback `public/wa` images kept as-is. (`waAgent.ts`)

## v0.19.2 — 2026-12-23 — Fix: letter-size colour check used a stale numeric size

- [x] **Root-cause fix for false "iwarai" on letter sizes** — on CK/XL the customer said "Black 3k" and the bot wrongly answered "Black iwarai … size 30 okkoma iwarai". Cause: `lastSizeInHistory` only recognised NUMERIC sizes (28–44), so when the current size was a LETTER size (XL/L/M…), it skipped past it and fell back to a STALE numeric size (an old "30" from earlier in a long chat), running the deterministic colour check against the wrong size. Taught the history/size resolver letter sizes (S–3XL) for both customer turns (`extractSize` ∪ `parseSize`) and the bot's "Shorts - XL Stock List" headers; also resolve a letter size given in the current message. Same bug class as v0.11.0's numeric stale-size fix, now covering letters. (`waAgent.ts`)

## v0.19.1 — 2026-12-23 — Natural Singlish + positive free-delivery wording (prompt only)

- [x] **Never proactively say "no free delivery"** — the bot was blurting "FREE delivery nehe / delivery paid thamai" (discouraging). New rule: the per-product "FREE DELIVERY:" note is internal-only; price-only questions get the price only; the delivery charge is mentioned ONLY when asked or at order confirmation; free delivery is announced ONLY when that product actually offers it (positively). (`waAgent.ts`)
- [x] **Natural Singlish wording** — added the owner's wording table (gannada? / ekak gannawanam / available colours saha stock / kamathi colour eka mokakda? / size eka saha colour eka kiyanna / 3k ho ita wada gaththoth / "total eka Rs. …" / "delivery charge eka Rs. 450යි"), less robotic phrasing, use "dear/sir/miss" sparingly (not every line), no repetition, answer the latest question directly. **Communication only — no change to pricing, stock, FreeDeliveryQty, delivery-fee calc or order logic.** (`waAgent.ts`)

## v0.19.0 — 2026-12-23 — Per-product free delivery (admin-configurable, bot + website)

- [x] **Free delivery is now PER PRODUCT** — replaces the flat "3+ items total" rule. Each product has a `FreeDeliveryQty`: buy that many of THAT product → free delivery (null/0 = no offer; paid). Mixed cart → free if ANY product reaches its own N. Default is NO free delivery — admin opts products in. Single source of truth: `Products.FreeDeliveryQty` (migration `2026-12-23-product-free-delivery-qty.sql`, seeded Corduroy Shorts = 3 to preserve the live offer). (`columnCase.ts`)
- [x] **Editable in both admin pages** — `/catalog` product edit ("Free delivery at (qty)") and `/wa-images` per product (by name). (`catalog/actions.ts`+`page.tsx`, `wa-images/actions.ts`+`page.tsx`)
- [x] **Applied on the WhatsApp bot** — money calc extracted to a pure, unit-tested `computeMoney` (`waMoney.ts`); each product's offer is fed into the live-stock grounding (`getCatalogSummary`/`getProductStockText`/`resolveVariant`) and the prompt's delivery rules rewritten from "3+ items" to per-product. (`waMoney.ts`, `waPendingOrders.ts`, `waStock.ts`, `waAgent.ts`) — 6 new unit tests (128/128).
- [x] **Applied on the website (additive)** — checkout server calc + cart/checkout display + PDF now grant free delivery when the value rule OR category rule OR a product's per-product N is met (only ever ADDS free-delivery cases). (`checkout/actions.ts`+`page.tsx`, `cart/page.tsx`, `storefront.ts`, `CartContext.tsx`, `AddToCart.tsx`, `product/[slug]/page.tsx`, `pdfGenerator.ts`)
- Note: the generic welcome + review-follow-up copy still say "3ක් → free" which stays accurate for Corduroy (=3); other products' offers are driven by their own `FreeDeliveryQty`.

## v0.18.5 — 2026-12-22 — Limited-stock trust notice (last colour)

- [x] **Limited-stock notice when only 1 colour left** — when the size the customer asked about has exactly ONE colour remaining, the bot now adds a polite Sinhala trust notice AFTER the stock list: stock is limited, the available colour/qty is above, and new stock is expected ~next week. Builds trust + urgency; the bot keeps showing the real remaining colour (never claims the size is sold out). Implemented globally via a `[LIMITED-1-COLOUR]` tag in the live-stock grounding (`getProductStockText`) + a prompt rule, so it applies to every product/size. No change for sizes with 2+ colours. (`waStock.ts`, `waAgent.ts`)

## v0.18.4 — 2026-12-22 — Unread count: browser tab + filter row

- [x] **Browser-tab unread count** — the tab title shows "(N) WhatsApp Inbox" so new customer messages are noticed even from another tab. (`page.tsx`)
- [x] **"Unread (N)" filter chip** — leftmost chip in the filter row shows how many chats are unread (red); tap it to show only unread chats. (`page.tsx`)

## v0.18.3 — 2026-12-22 — Follow-up message: drop channel-invite block

- [x] **Follow-up trimmed** — removed the "Join the EssenceFit WhatsApp Channel" block from the review follow-up; it's now just the Sinhala order-nudge + Free-Delivery-on-3 offer (+ the 4 review images). (`waFollowup.ts`)

## v0.18.2 — 2026-12-22 — "Send follow-up now" button (inbox)

- [x] **Manual follow-up send** — a "Follow-up" button in the inbox thread sends the review follow-up (caption + 4 review images) to the open chat on demand, inside the 24h window. Records the turns with their `wamid` so delivery ticks (✓/✓✓) show; does NOT stamp `followup_sent_at` so it can be re-sent/tested and won't block the daily cron. New `sendFollowupTo` / `sendFollowupNow`. (`waFollowup.ts`, `wa-inbox/actions.ts`, `page.tsx`)

## v0.18.1 — 2026-12-22 — "Manual" filter in the inbox list

- [x] **Manual-only filter** — a "Manual" chip in the conversation list shows only chats you've taken over (bot paused), so you can jump straight to the ones you're handling by hand (and place orders from them). (`page.tsx`)

## v0.18.0 — 2026-12-22 — Create order from a manual chat (inbox)

- [x] **"Create order" button in the inbox thread** — fixes the gap where the owner takes over (pauses the bot), the customer then orders, but the bot never captured it so nothing reached `/wa-orders`. The button reads the conversation, the **AI extracts the order** (product/size/colour/qty + name/address/phone, grounded on the live catalog), and saves it as a pending order. (`wa-inbox/actions.ts` `draftOrderFromChat`, `page.tsx`)
- [x] **Review + place in one place** — a panel shows the drafted items (with ⚠ flags for unmatched/low-stock lines), name/phone/address, and totals; **Place order** runs the normal pipeline (`placeWaPending` → real order + stock deduction + customer confirmation + Sinhala delivery notice + nearest-branch + PDF invoice). "WA Orders" link to review there instead. tsc clean, 122/122.

## v0.17.4 — 2026-12-22 — Inbox full-screen mode

- [x] **Full-screen `/wa-inbox`** — a "Full screen" button fills the whole monitor (sidebar + topbar + browser chrome gone, like WhatsApp Web) via the Fullscreen API; Esc or the "Exit" button returns. More room to read chats and work. (`page.tsx`)

## v0.17.3 — 2026-12-22 — Low-stock ⚡ scarcity nudge

- [x] **⚡ on low-stock colours (≤5)** — the stock list keeps the exact "N pcs" display but now adds a ⚡ to any colour with **5 or fewer** in stock, as a gentle scarcity nudge (e.g. "• Black - 3 pcs ⚡"). Baked into the AI grounding (`getProductStockText`) + the STOCK LIST FORMAT instruction, and into the deterministic replies (`formatStockReply` fallback, colour-availability check) so it's consistent. Healthy stock is unchanged. (`waStock.ts`, `waAgent.ts`, `waReply.ts`) Unit-tested (122/122).

## v0.17.2 — 2026-12-22 — Bot answers "which branch?" questions

- [x] **Branch-inquiry intent** — the bot now handles "delivery branch eka mokakda / nearest branch / parcel eka mona branch ekeda / fardar office koheda" etc. (Singlish + Sinhala). Deterministic (the AI doesn't know the branch list): it reads the customer's address from the chat, finds the **nearest Fardar branch**, and replies with the **branch name + phone numbers**. New `detectBranchInquiry`. (`waReply.ts`, `webhook/route.ts`, `fardarBranches.ts`)
- [x] **Ask-then-answer when no address** — if we don't have the customer's area yet, the bot asks for their town; their next reply (a town) is matched and answered with the branch + numbers. Never pauses or hands off. Unit-tested (121/121). (`test/unit/fardar-branches.test.ts`)

## v0.17.1 — 2026-12-22 — Nearest Fardar branch + contacts on the delivery notice

- [x] **Nearest branch auto-attached** — the post-order delivery notice now appends the customer's **nearest Fardar branch + phone numbers**, matched from their delivery address against the 101-branch list (`fdedomestic.com/all_branches.php`). So if there's a delivery issue they can call their local branch directly. (`fardarBranches.ts`, `wa-orders/actions.ts`)
- [x] **Safe matching** — matches a branch town as a WHOLE word and **skips road-name false positives** (e.g. "Galle Road" in a Colombo address won't pick the Galle branch); when several towns appear, the LAST (destination) wins; Colombo/suburb aliases map to the right branch (e.g. Nugegoda→Kohuwala, Dehiwala→Ratmalana, Colombo→City Office). If nothing matches confidently it appends nothing — the notice still goes out. Unit-tested (7 cases; 119/119). (`test/unit/fardar-branches.test.ts`)

## v0.17.0 — 2026-12-22 — Branded PDF invoice to the customer

- [x] **PDF invoice on order placement** — when the owner places a WhatsApp order, the customer now also gets a clean branded **PDF invoice** (document) alongside the text confirmation: store **logo** (from Store Settings), order reference + date, itemised lines with per-line amounts, subtotal / delivery / total, and a thank-you footer. Built with `pdf-lib` (embeds its own fonts — no font-file/system dependency) + `sharp` (normalises any logo format → PNG). (`waInvoice.ts`, `waSend.ts` `sendWhatsAppDocumentById`, `waConvo.ts` `appendOutboundDocId`, `wa-orders/actions.ts`)
- [x] **100% consistent figures** — every number comes from the SAME `PendingOrder` that places the real order (and the real order id), so the invoice can never disagree with what was ordered. Non-Latin characters in customer-supplied fields are stripped so the standard-font PDF never fails. Shows in the inbox thread as a document; **free** (a reply inside the 24h window). Generation/send is best-effort — a failure never blocks the placed order.

## v0.16.3 — 2026-12-22 — Natural pacing between bubbles

- [x] **Human-like pacing** — a multi-part reply (text → image(s) → size-ask) no longer dumps all at once; the bot re-shows "typing…" and waits a short, length-proportional beat (≤~1.1s) before each following bubble, so it reads like a person typing. Only on the AI multi-bubble path; bounded so the webhook still acks Meta quickly (a slow 200 triggers resends). (`webhook/route.ts` `paceBeforeNextBubble`)

## v0.16.2 — 2026-12-22 — Emoji reactions + quoted replies (human feel)

- [x] **❤️ reaction on a captured order** — when the bot cleanly captures a fully-fillable order, it reacts with ❤️ on the customer's message — a warm human "got it". Only fires on a clean capture (not on shortages or restricted customers). New `sendWhatsAppReaction`; `runAgent` now returns `orderCaptured`. (`waSend.ts`, `waAgent.ts`, `webhook/route.ts`)
- [x] **Quoted replies** — the bot's main answer now quotes the customer's message (WhatsApp reply context), like a person answering a specific question; also on the 2a stock fallback. `sendWhatsAppText` takes an optional `replyToMessageId`. (`waSend.ts`, `webhook/route.ts`)

## v0.16.1 — 2026-12-22 — "Typing…" indicator to the customer

- [x] **Bot shows "typing…" while composing** — when a customer messages, the bot now sends WhatsApp's typing indicator right before the AI composes its reply; it auto-clears when the reply sends (or after ~25s). Feels like a real person is replying instead of a silent gap. Built on the existing read-receipt call; best-effort (never blocks the reply), and older Graph versions that don't support it just mark the message read. (`waSend.ts` `sendTypingIndicator`, `webhook/route.ts`)

## v0.16.0 — 2026-12-22 — Customer identity in the inbox (avatar, history, source ad)

- [x] **Initials avatar** — WhatsApp gives no profile photo (Cloud API privacy limit), so each chat shows a deterministic coloured initials avatar (same number → same colour) in the conversation list and the chat header, like WhatsApp Web's no-photo fallback. (`page.tsx` `Avatar`)
- [x] **"Who is this customer" badges in the chat header** — matches the number (9-digit key, all SL formats) against our own data and shows: **↩ Returning · N orders** (with last-order date on hover), **⚠ N returns**, and **⛔ Restricted** if on the RTO block list. New `getCustomerSummary(phone)` reads `orders` + `return_customers`. (`returnCustomers.ts`, `wa-inbox/actions.ts`, `page.tsx`)
- [x] **"Came from [ad]" badge** — surfaces the Click-to-WhatsApp ad the customer arrived from (headline/body), read from the `referral` jsonb we already capture on first contact. New `getWaReferral(waId)`. (`waConvo.ts`, `wa-inbox/actions.ts`, `page.tsx`)
- Note: real WhatsApp **profile pictures are impossible** on the Cloud API — only the self-set display name is provided. The initials avatar is the supported stand-in.

## v0.15.4 — 2026-12-22 — New follow-up message (order nudge + channel invite)

- [x] **Follow-up caption replaced** — swapped the old "customers trust us" Singlish line for the owner's new Sinhala **order-nudge + Free-Delivery-on-3 offer + WhatsApp-channel invite** message. Still sends with the same 4 review screenshots, same once-per-customer / 24h-window rules. (`waFollowup.ts`)

## v0.15.3 — 2026-12-22 — Review follow-up stuck at ✓ (missing wamid)

- [x] **Follow-up delivery ticks fixed** — the review follow-up looked "sent but never delivered" (frozen at a single ✓) for every customer. Root cause: `recordFollowup` saved the caption + review-image turns with a hardcoded `status:"sent"` but **no `wamid`**, so WhatsApp's delivery/read status webhooks (`updateStatusByWamid` matches by `wamid`) could never advance them to ✓✓ — unlike every other outbound path, which stores the id. The messages were in fact sent inside the open 24h window (WhatsApp returned a wamid) and almost certainly delivered; only the tick was wrong. Now each follow-up turn stores its `wamid`, so ✓ → ✓✓ → read updates correctly. (Past follow-ups can't be back-filled — they have no stored id.) (`waFollowup.ts`)

## v0.15.2 — 2026-12-22 — Inbox auto-recovers from stale-tab 404 loop

- [x] **`/wa-inbox` self-heals after a deploy** — an open tab running an old bundle POSTed server-action IDs the new deployment no longer had → `POST /wa-inbox 404` looping every 15s (the auto-poll), spamming the console and "failed to load". The page now counts consecutive load failures and, on a streak (deploy version skew), **reloads once** to pick up the new bundle — guarded by a 60s cooldown so a genuinely-down backend can't reload-loop. (NB: the earlier "failed to load chats" had two causes — the DB-pool one fixed in v0.15.1, and this client-side stale-tab one.) (`page.tsx`)

## v0.15.1 — 2026-12-22 — Voice-delivery fix + DB connection resilience

- [x] **Voice notes now actually deliver** — sends failed on delivery with `131053 Media upload error — mediaEngineStatus: 0` (WhatsApp's media engine rejecting Safari's fragmented `mp4` container, even though it stored & played it). The recorder now **always re-encodes every recording to a clean mono mp3** instead of passing Safari `mp4` / Firefox `ogg` through, so it's accepted on all devices. The failure reason is also now shown on the ✗ (code — title — details) for future diagnosis. (`recorder.ts`, `webhook/route.ts`, `waConvo.ts`, `page.tsx`)
- [x] **Root-cause fix for intermittent "failed to load chats" (self-heals, no refresh)** — the shared pg pool handed out connections Supabase's pooler had already closed, so a query threw `Connection terminated`/`ECONNRESET` until a manual refresh grabbed a fresh one. Fixed at the pool layer so the WHOLE app benefits (not just the inbox): added a `pool.on('error')` handler, `idleTimeoutMillis`/`connectionTimeoutMillis`/`keepAlive`/`allowExitOnIdle` so idle clients are recycled before the pooler kills them, and a **transparent retry** on connection-level errors in `getDb()` (safe — the query never ran). Replaces yesterday's per-screen `loadThread` retry band-aid. (`sqlShim.ts`, `db.ts`)

## v0.15.0 — 2026-12-22 — Manual voice notes from the inbox

- [x] **Owner can record & send a voice note in `/wa-inbox`** — a mic button records live (hold-to-record style), shows an elapsed timer, then **Stop & send** (or ✕ to discard). Sent as a WhatsApp audio/voice message inside the free 24h window; shows a player in the thread. **Manual only — the bot NEVER sends audio on its own.** (`page.tsx`, `recorder.ts`, `wa-inbox/actions.ts` `uploadWaVoice`, `waSend.ts` `sendWhatsAppAudio`/`sendWhatsAppAudioById`, `waConvo.ts` `appendOutboundAudioId`)
- [x] **Cross-browser format handling** — WhatsApp rejects `webm`, which Chrome/Android record by default. The recorder keeps Safari's `mp4` / Firefox's `ogg` as-is and **transcodes Chrome/Android `webm`→`mp3` in the browser** (lazy-loaded `@breezystack/lamejs`, pure JS, mono 96kbps) so it works on every device. Server validates the MIME against WhatsApp's accepted set + a 16MB cap. (`recorder.ts`)

## v0.14.0 — 2026-12-22 — Comprehension regression net (eval corpus)

- [x] **Bot eval/regression corpus** — a frozen set of real-world customer messages labelled with the expected deterministic parse, run in `npm run test:unit`. Guards the comprehension bug classes that kept recurring: colour-word product hijack, "1 කියද" = price-not-size, wholesale vs retail haggling, mixed/stale sizes, image-request vs incidental colour. 58 messages / 70 assertions across all 10 parse+intent functions; add a real message + expected labels and it becomes a permanent guardrail. (`test/unit/wa-eval-corpus.ts`, `test/unit/wa-eval.test.ts`)
- [x] **`matchCatalog` moved to the pure `waReply.ts`** — product resolution (+ `PRODUCT_ALIASES`/`GENERIC_WORDS`/`COLOUR_WORDS`) relocated **verbatim** from `waAgent.ts` into the DB-free module so it's unit-testable; `waAgent.ts` imports it. No behaviour change (`tsc` clean, 112/112 unit tests pass).
- [x] **Found (not fixed): "size eka 32" gap** — the deterministic `extractSize` matches "size 32" but not "size eka 32" (the "eka" in between); that phrasing currently relies on the LLM layer. Documented in the corpus with a note; flip the label if `extractSize` is taught the pattern.

## v0.13.0 — 2026-12-15 — Wholesale → manual handoff, phone paste fix

- [x] **Wholesale / bulk / resale → manual + Telegram** — the bot never quotes wholesale prices. A wholesale inquiry (`wholesale`/`thoga`/`bulk order`/`resale`/`shop ekakata ganna`/`minimum order`/`price list`/`10k gaththoth adu`/`20 pieces walata price`/…) now auto-replies the owner's Sinhala "yes, tell us product + quantity" message, **pauses the bot (manual)**, and **alerts the owner on Telegram** — same handoff flow as a human request. New `detectWholesaleIntent` + `[[HANDOFF:wholesale]]`; retail single-item haggling still stays "price fixed". Unit-tested. (`waReply.ts`, `waNotify.ts`, `webhook/route.ts`, `waAgent.ts`)
- [x] **Orders page — Customer Phone paste fixed** — pasting a number that didn't start with `0` (e.g. `762946381`, `76 294 6381`, `+94…`) silently wiped the field. `cleanPhoneInput` now restores the leading `0` / strips the country code instead of rejecting the paste. (`phoneMask.ts`)

## v0.12.0 — 2026-12-12 — Real-WhatsApp inbox theme, delivery notice, price-not-size

- [x] **Real-WhatsApp chat theme in `/wa-inbox`** — beige doodle background (dark-aware), WhatsApp-green outgoing bubbles / white incoming bubbles with corner tails, time + ✓/✓✓/blue ticks tucked inside each bubble, WhatsApp panel colour on the chat header + input bar. (`page.tsx`)
- [x] **Sinhala delivery-handling notice after confirmation** — `/wa-orders` "Create order" now sends a second message after the confirmation: the courier will phone (please answer), and only confirm if you'll accept the parcel — a refused/returned parcel costs ~Rs 900. Best-effort, same 24h free window. (`c31a2a7`)
- [x] **"1 කියද" is price-for-one, not "size 1"** — a lone small number with "kiyada" is a price-for-that-quantity question; 1/2/3 is never a size (sizes are only 28–40 / S–3XL). Folded in the owner's fuller price/ordering/quantity Singlish glossaries. (`06b0f4b`)

## v0.11.0 — 2026-12-11 — Review follow-up + order-intent accuracy

- [x] **Review follow-up to silent customers** — hourly cron nudges customers who went quiet, with review images, strictly inside the free 24h window. (`43c9969`)
- [x] **Daily cron schedule fix** — Vercel Hobby plan allows only one cron/day; schedule corrected so the job actually runs. (`9ca92fc`)
- [x] **New intents: payment-method, other-products, correction, 3-for-free** — bot handles COD payment questions, "show me other products", order corrections, and the buy-3-get-free-delivery offer. (`07cac46`)
- [x] **Colour stock check — false "sold out" fixed** — deterministic check was reporting in-stock colours as out of stock. (`d90a3df`)
- [x] **Stay-on-bot for out-of-stock colour** — handling an out-of-stock colour no longer drops the chat to manual. (`91c35f1`)
- [x] **Stale-size bug fixed** — colour check was using the wrong/stale size and clobbering otherwise-valid orders. (`dbbb9d9`)
- [x] **Colour-word product hijack fixed** — typing a colour like "Black" no longer flips the product (e.g. to "Regular Black Polo Collar T-Shirt") and no longer causes "size has stock but all sold out". (`fdbf9dd`)

## v0.10.0 — 2026-12-10 — Deterministic colour stock check

- [x] **Deterministic colour stock check on colour selection** — when the customer picks a colour, the bot checks real DB stock itself instead of trusting the LLM. (`1c0181a`)
- [x] **Quantity-aware + negation-safe** — the colour check respects requested quantity and understands negations. (`531a453`)
- [x] **"colour epa" handling** — "don't want that colour" removes it from the order but keeps it visible in the available list. (`1763801`)

## v0.9.0 — 2026-12-08 — Out-of-stock guards + conversation labels

- [x] **Never confirm an out-of-stock line** — bot will not "confirm" an order line that has no stock. (`a8463e5`)
- [x] **No reasoning leaks, softer tone** — stopped internal reasoning from leaking into replies; softened tone; reassures customers during parcel checks. (`2ab69ea`)
- [x] **Never punt stock/colour/size questions to a human** — the bot answers these itself rather than handing off. (`5582fff`)
- [x] **Never confirm without ORDER tag or stock** — guard against premature confirmations. (`b4278de`)
- [x] **Conversation labels in /wa-inbox** — tag, filter, and organise chats; filter chips wrap instead of scrolling. (`2a22a19`, `bce9793`)

## v0.8.0 — 2026-12-07 — Analytics, Telegram alerts, media perf

- [x] **WhatsApp bot analytics dashboard** — `/wa-analytics`; container matched to other admin pages. (`05b01b5`, `45d2ee6`)
- [x] **Telegram owner phone alerts** — handoffs and bot-collected orders ping the owner's phone via Telegram. (`e3868bd`)
- [x] **Image upload compression** — uploads resized/compressed to WebP (`sharp`); lockfile updated. (`d7d23ab`, `d14d161`)
- [x] **Mobile inbox + topbar** — `/wa-inbox` single-pane mobile layout with a back button; tighter topbar on mobile. (`8a26664`, `887b7da`)
- [x] **Corduroy size-chart image updated.** (`bc4b571`)
- [ ] ~~Send real product photo on explicit request~~ — built then **reverted** (`bd43781` → `ae4a2e1`).

## v0.7.0 — 2026-12-03 — Inbox search, media rendering, topbar entry

- [x] **Inbox search by chat content** — search by address, name, phone, or any text. (`4e29945`)
- [x] **Voice / video / docs render correctly + send multiple images.** (`3a9ae11`)
- [x] **Top-bar WhatsApp icon → opens /wa-inbox.** (`a182dbc`, `8f2c8e5`)
- [x] **Disable inbox send when the 24h free window is closed** — prevents accidental paid messages. (`a8d5880`)
- [x] **Live prices only; colour-list = direct order; delivery added to total.** (`1966b1c`)
- [x] **Corduroy welcome template** — sizes 28–40, pricing note; 38/40 = Rs 1,700 shown explicitly. (`dbba632`, `81bc822`)
- [ ] ~~Free within-24h auto follow-up~~ — built then **reverted** (owner wants zero cost risk) (`f06dd27` → `c2eb942`).

## v0.6.0 — 2026-12-01 — Pricing, campaigns, receipts, inbox images

- [x] **Size-based pricing from the system** — bot quotes the real per-size price from the DB. (`7611686`)
- [x] **Ad campaign control** — `/wa-campaigns`: pick product + window; bot defaults to the running ad product. (`689e4d4`)
- [x] **Delivery / read receipts in the inbox** — ✓ / ✓✓ / blue ✓✓ / ✗. (`c851704`)
- [x] **Unread badges per customer** — red dot then a numeric count. (`bfeab35`, `8151495`)
- [x] **Send images from computer/phone** in the inbox. (`cd99698`)
- [x] **Send each image once; re-send only on explicit request.** (`e6f9bd0`)
- [x] **First contact without a size → send size chart + colour images.** (`474c01c`)
- [x] **Labeled Corduroy colour grids** (new filenames to bust WhatsApp's cache). (`e3a6826`, `5965b7f`)
- [x] **Inbox quality-of-life** — instant refresh on tab focus; recognise size 40; always-Sinhala size-ask; full chat history; thread height/scroll fixes. (`60d2810`, `eb77917`, `8a98b2c`, `a2e54e6`)

## v0.5.0 — 2026-11-30 — Inbox, handoffs, notifications, media capture

- [x] **Manual-reply inbox `/wa-inbox`** — thread view, hand reply, Take over / Resume pause toggle. (`434d745`)
- [x] **Customer order-confirmation** — Create order WhatsApps an itemised confirmation. (`434d745`)
- [x] **Owner notification on new pending order** (email → `/wa-orders`). (`311d685`, `9b05b48`)
- [x] **Customization → human handoff** — gathers the request, never quotes a custom price, `[[HANDOFF:customization]]` pauses + emails. (`311d685`)
- [x] **General "needs a human" handoff** — agent/complaint/return/refund/inbound-image → pause + owner email. (`fa81502`)
- [x] **Customization early heads-up** — owner emailed on first mention; bot keeps gathering. (`77e475d`)
- [x] **Inbound media capture** — customer images/docs stored and shown via admin-gated proxy. (`06e6186`)
- [x] **Webhook success logging + inbox timestamps & live refresh.** (`040cbe2`)
- [x] **Singlish comprehension guide** baked into the prompt; dedup pending orders (one active per customer). (`79d6a92`)
- [x] **/wa-orders fixes** — was showing Rs.0 / no details / reject-all; nicer reject confirm. (`76716f3`)

## v0.4.0 — 2026-11-26 — Order collection (Phase 2c) + per-product images

- [x] **Phase 2c — bot collects orders, human places them** — `[[ORDER:…]]` → `wa_pending_orders`, placed from `/wa-orders`. (`cec2183`)
- [x] **Per-product images** (CK / Ceylon / Eddie / Corduroy). (`8ac046a`)
- [x] **Reliable product recognition + size-chart/colour images sent together.** (`92810a7`, `c8f9239`)
- [x] **Orders, edits, breakdowns, Singlish, reliability fixes.** (`45eaafb`)
- [x] **Verbatim welcome on first contact + understand "ina 36"; tuned to real sales patterns.** (`5321104`, `5912971`)
- [x] **Short-line replies for WhatsApp readability;** doc fix (provider is Claude, not Gemini). (`1b69c43`, `d0e2ea9`)

## v0.3.0 — 2026-11-25 — AI brain (Phase 2b)

- [x] **Phase 2b AI brain** — product scoping, honorifics, image tags; conversation memory (`wa_conversations`). (`2a5382e`)
- [x] **Switched provider to Claude Haiku 5.5** after Gemini free-tier 429/503 walls; provider-swappable via `waAi.ts`. (`c2a967d`, `4261762`, `c842e70`, `ac18569`, `60d133b`)
- [x] **Send product photos + much shorter replies;** compress images so both photos send; colours as inline list; ground AI with full stock. (`4bb1480`, `e9fa1f5`, `31dba35`, `bcc1b19`, `2f72a8a`)

## v0.2.0 — 2026-11-24 — Live-stock reply (Phase 2a)

- [x] **Phase 2a** — bot answers a bare size with live stock (colours + qty grouped by product), no AI key needed; size-alias normalisation; de-dupe + read receipts. (`7f722cd`)

## v0.1.0 — 2026-11-19 — Webhook + auto-reply (Phase 1)

- [x] **Phase 1** — WhatsApp Cloud API webhook: GET verify handshake + POST handler, optional signature check, deployed to prod. (`eacc3d4`, `1c5edc1`)

## v0.0.1 — 2026-11-09 — Welcome templates (pre-bot)

- [x] Welcome template for sizes 30–36; Corduroy Shorts description added. (`edc184c`, `af4660c`)

---

### Reverted / abandoned

| What | Built | Reverted | Reason |
|---|---|---|---|
| Send real product photo on explicit request | `bd43781` (2026-12-07) | `ae4a2e1` | Rolled back |
| Free within-24h auto follow-up (5h quiet) | `f06dd27` (2026-12-03) | `c2eb942` | Owner wants zero cost risk |

### How to update this file
On each chatbot change, add a line under the current day's version (or start a new `## v0.X.0 — <date>` section for a new day), mark it `[x]`, cite the commit hash, and bump **Current version** + **Last updated** at the top.
