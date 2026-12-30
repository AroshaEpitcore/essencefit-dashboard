import { generateReply } from "@/lib/waAi";
import { getConvo, saveConvo, type WaConvo } from "@/lib/waConvo";
import {
  getStockBySize,
  getCatalogSummary,
  getProductStockText,
  getColourAvailability,
  type CatalogItem,
} from "@/lib/waStock";
import {
  extractSize,
  parseSize,
  expandSizeAliases,
  parseImageTags,
  parseOrderTag,
  parseProductTag,
  parseHandoffTag,
  detectImageRequest,
  detectColourOrder,
  detectColours,
  matchCatalog,
  sizesMentioned,
  resolveProductImages,
  isImageIntent,
  formatOrderShortageReply,
  WA_IMAGE_PATHS,
  type ImageIntent,
  type ProductStock,
  type ShortLine,
  type ColourReq,
} from "@/lib/waReply";
import { savePendingOrder, type PendingLineItem } from "@/lib/waPendingOrders";
import { checkRestricted } from "@/lib/returnCustomers";
import { setPaused } from "@/lib/waConvo";
import { notifyHumanHandoff } from "@/lib/waNotify";
import { getActiveCampaignProducts } from "@/lib/waCampaigns";
import { getProductMediaMap, type ProductMediaUrls } from "@/lib/waProductMedia";

/*
 * The WhatsApp bot "brain" (Phase 2b). Given an inbound message it:
 *   1. loads the customer's conversation memory (ad product, honorific, history),
 *   2. grounds the AI with the live catalog + real stock for any size mentioned,
 *   3. asks the AI (Claude) for a reply (Singlish-aware, honorific-aware, product-scoped),
 *   4. extracts any [[IMG:…]] tags into images to attach,
 *   5. saves the updated memory.
 * Returns null if the AI is unavailable so the webhook can fall back to the
 * deterministic 2a stock reply (bot never goes silent).
 */

const BASE_URL = process.env.WA_PUBLIC_BASE_URL || "https://essencefit.lk";

// Sent instead of an order confirmation when an admin has restricted this number
// (a repeat RTO customer). Then the bot pauses (manual mode) and alerts the owner
// on Telegram so a human can take over in /wa-inbox.
const RESTRICTED_ORDER_REPLY =
  "🙏 සමාවන්න! ඔබගේ පෙර ඇණවුමක් ලබාදීමෙන් පසුව එම පාර්සලය භාර නොගැනීම හේතුවෙන් නැවත අප වෙත ලැබී ඇති නිසා, දැනට මෙම දුරකථන අංකය යටතේ නව ඇණවුම් භාරගැනීම තාවකාලිකව සීමා කර ඇත.\n\n" +
  "මේ පිළිබඳ වැඩිදුර තොරතුරු ලබාගැනීමට හෝ ඔබගේ ගැටලුව සාකච්ඡා කිරීමට කරුණාකර අපගේ කණ්ඩායම සමඟ සම්බන්ධ වන්න.\n\n" +
  "ඔබගේ අවබෝධය සහ සහයෝගය පිළිබඳව බොහොම ස්තූතියි! ❤️";

// The shop's standard opening message (from the admin WhatsApp templates),
// sent verbatim on first contact for Corduroy Shorts — mirrors the manual flow.
const CORDUROY_WELCOME = `Thank you so much for choosing EssenceFit 🙌

✅ Any 3 items — Free Delivery !

මේක සාමාන්‍ය Baby Corduroy නෙවෙයි. උසස් තත්ත්වයේ Imported Corduroy Material එකකින් නිෂ්පාදනය කරලා තියෙන විශේෂ Collection එකක්.

Casual outings, trips සහ everyday outfits වලට perfect match වෙන stylish look එකක් වගේම, හොඳ durability එකකුත් මේ material එකේ තියෙනවා.

Imported material එකක් නිසා කල්පැවැත්ම ගැනත් විශ්වාසයෙන් යුතුව අවුරුදු ගණනාවක් භාවිතා කරන්න පුළුවන්.

👖 එකක් රු. 1,500යි. (38, 40 size නම් රු. 1,700යි)
🚚 Shorts 3ක් ගත්තොත් Free Delivery!`;

export type AgentInput = {
  waId: string;
  text: string;
  profileName?: string | null;
  referral?: WaReferral | null;
};
export type AgentResult = { text: string; images: string[]; trailingText?: string; orderCaptured?: boolean };

// Size-ask sent as the final message on first Corduroy contact (after the photos).
// Always Sinhala — the ad's pre-filled message is always English, so detecting
// language from it is unreliable; our customers are Sinhala/Singlish.
const SIZE_ASK = "Size කොහොමද sir / miss? 🙂\nඔයාගේ size එකට available colours list එක මම එවන්නම්.";

/* ---- Per-product image resolution (DB first, built-in public/wa fallback) ---- */

type ImgPair = { key: string; url: string };

// Built-in static images for an intent → {key,url} pairs (the public/wa files).
function staticPairs(product: string, intent: ImageIntent): ImgPair[] {
  return resolveProductImages(product, [intent]).map((k) => ({
    key: k,
    url: `${BASE_URL}${WA_IMAGE_PATHS[k]}`,
  }));
}

// The colours image set for a product = the collage (it shows every colour), so
// both the proactive first-send and a general colours ask use it. Built-in
// public/wa grid is the last-resort fallback. (Per-colour images are handled
// separately, only on a specific-colour ask.)
function coloursPairs(product: string, p: string, media: ProductMediaUrls | undefined): ImgPair[] {
  const collage: ImgPair[] = (media?.collageUrls ?? []).map((u, i) => ({
    key: `db:${p}:collage:${i}`,
    url: u,
  }));
  if (collage.length) return collage;
  return staticPairs(product, "colours");
}

function chartPairs(product: string, p: string, media: ProductMediaUrls | undefined): ImgPair[] {
  if (media?.sizeChartUrl) return [{ key: `db:${p}:chart`, url: media.sizeChartUrl }];
  return staticPairs(product, "size-chart");
}

/* ---- First-contact welcome ---- */

// The welcome text for a product: per-product from /wa-images, else the built-in
// Corduroy welcome (so Corduroy works until a row is set), else none.
function welcomeFor(product: string | null, media: ProductMediaUrls | undefined): string | null {
  return media?.welcomeText || (/corduroy/i.test(product ?? "") ? CORDUROY_WELCOME : null);
}

// Builds the first-contact reply: welcome text → size chart + collage → the
// common size-ask line. Mutates convo (history + sentImages); caller saves.
function buildWelcome(
  convo: WaConvo,
  media: ProductMediaUrls | undefined,
  input: AgentInput,
  welcomeText: string
): AgentResult {
  // Order for every product: size chart first, then the collage image(s).
  const welcomePairs = [
    ...resolveMediaPairs(convo.productName, ["size-chart"], media),
    ...resolveMediaPairs(convo.productName, ["colours"], media),
  ];
  const welcomeUrls = [...new Set(welcomePairs.map((pr) => pr.url))];
  const welcomeImages = welcomePairs.map((pr) => pr.key);
  const now = () => new Date().toISOString();
  convo.history = [
    ...convo.history,
    { role: "user", text: input.text, ts: now() },
    { role: "model", text: welcomeText, ts: now() },
    // image turns so the admin inbox shows what the bot sent
    ...welcomeUrls.map((url) => ({ role: "model" as const, text: "", ts: now(), media: { url } })),
    { role: "model", text: SIZE_ASK, ts: now() }, // the common size-ask line
  ];
  // Remember we sent these so they aren't auto-resent later (only on request).
  convo.sentImages = [...new Set([...(convo.sentImages ?? []), ...welcomeImages])];
  return { text: welcomeText, images: welcomeUrls, trailingText: SIZE_ASK };
}

// Resolves the image URLs (each with a stable dedup key) for the given intents,
// DB-first then built-in.
function resolveMediaPairs(
  product: string | null,
  intents: ImageIntent[],
  media: ProductMediaUrls | undefined
): ImgPair[] {
  if (!product) return [];
  const p = product.trim().toLowerCase();
  const out: ImgPair[] = [];
  if (intents.includes("colours") || intents.includes("photos")) {
    out.push(...coloursPairs(product, p, media));
  }
  if (intents.includes("size-chart")) out.push(...chartPairs(product, p, media));
  return out;
}

export async function runAgent(input: AgentInput): Promise<AgentResult | null> {
  // A transient DB hiccup must not throw the whole agent (that drops the
  // customer to the jarring 2a greeting) — degrade gracefully instead.
  let convo: WaConvo;
  try {
    convo = await getConvo(input.waId);
  } catch (err) {
    console.error("[wa/agent] getConvo failed:", err);
    convo = { waId: input.waId, profileName: null, honorific: null, productName: null, history: [], sentImages: [], labels: [] };
  }

  // Merge anything new from this message.
  if (input.profileName && !convo.profileName) convo.profileName = input.profileName;
  const productFromAd = input.referral ? guessProduct(input.referral) : null;

  // Ground the AI with real data.
  let catalog: Awaited<ReturnType<typeof getCatalogSummary>> = [];
  try {
    catalog = await getCatalogSummary();
  } catch (err) {
    console.error("[wa/agent] getCatalogSummary failed:", err);
  }
  const prevProductName = convo.productName;
  // Which product's ad is running right now (owner sets this at /wa-campaigns) —
  // the DEFAULT when the customer gives no other signal, so a bare "hi" from the
  // ad is scoped to the advertised product.
  let campaignProducts: string[] = [];
  try {
    campaignProducts = await getActiveCampaignProducts();
  } catch (err) {
    console.error("[wa/agent] getActiveCampaignProducts failed:", err);
  }
  const campaignProduct =
    campaignProducts.find((p) =>
      catalog.some((c) => c.product.toLowerCase() === p.toLowerCase())
    ) ?? null;

  // Resolve the product from the customer's CURRENT words first (so they can
  // switch products mid-chat), then prior context, then the ad referral, then the
  // running campaign. The AI can also override after the reply (typo-tolerant
  // [[PRODUCT]] tag below).
  const msgProduct = matchCatalog(input.text, catalog);
  const adProduct = productFromAd ? matchCatalog(productFromAd, catalog) : null;
  const resolvedProduct = msgProduct || convo.productName || adProduct || campaignProduct;
  if (resolvedProduct) convo.productName = resolvedProduct;

  // Per-product images (first-send collage / single colours / size chart) set in
  // /wa-images. Best-effort (cached) — any miss falls back to the built-in images.
  let mediaMap: Record<string, ProductMediaUrls> = {};
  try {
    mediaMap = await getProductMediaMap();
  } catch (err) {
    console.error("[wa/agent] getProductMediaMap failed:", err);
  }
  const productMedia = convo.productName
    ? mediaMap[convo.productName.trim().toLowerCase()]
    : undefined;

  // First contact with a product, OR the customer SHIFTING to a DIFFERENT product
  // (resolved DETERMINISTICALLY — ad referral, exact name, campaign default) → send
  // that product's scripted welcome + size chart + collages, no AI call. Fires on
  // the first product AND whenever the product changes (so shifting CK → Corduroy
  // greets with Corduroy's welcome/media). Skipped if they already gave a size. If
  // the product is only recognised by the AI (a typo like "Codroy"), the post-AI
  // branch below catches it instead.
  const productChanged = !!convo.productName && convo.productName !== prevProductName;
  if ((!prevProductName || productChanged) && !extractSize(input.text) && convo.productName) {
    const welcomeText = welcomeFor(convo.productName, productMedia);
    if (welcomeText) {
      const res = buildWelcome(convo, productMedia, input, welcomeText);
      try {
        await saveConvo(convo, input.referral ?? undefined);
      } catch (err) {
        console.error("[wa/agent] saveConvo (welcome) failed:", err);
      }
      return res;
    }
  }

  const size = extractSize(input.text);
  let sizeStock: ProductStock[] | null = null;
  if (size) {
    try {
      sizeStock = await getStockBySize(size);
    } catch (err) {
      console.error("[wa/agent] stock lookup failed:", err);
    }
  }

  // Always load the resolved product's full live stock so the AI has real
  // numbers every turn and never walks back figures it already gave.
  let productStock = "";
  if (convo.productName) {
    try {
      productStock = await getProductStockText(convo.productName);
    } catch (err) {
      console.error("[wa/agent] product stock lookup failed:", err);
    }
  }

  const system = buildSystemPrompt(convo, catalog, input.referral ?? null, size, sizeStock, productStock, campaignProducts);
  // Feed the model only recent TEXT turns — drop the bot's image-only turns (kept
  // for the inbox, not for AI context) and cap to the last 20 so a long stored
  // transcript doesn't bloat the prompt.
  const historyForAi = convo.history
    .filter((t) => !(t.media && !(t.text && t.text.trim())))
    .slice(-20);
  const raw = await generateReply(system, historyForAi, input.text);
  if (!raw) return null; // AI unavailable → caller falls back to 2a

  // The AI identifies the product (handles typos like "Codrouy") via a
  // [[PRODUCT:<name>]] tag — validate it against the catalog and use it (it's
  // authoritative, and matches what the AI actually said to the customer).
  const { text: afterProduct, product: taggedProduct } = parseProductTag(raw);
  if (taggedProduct) {
    const matched =
      catalog.find((c) => c.product.toLowerCase() === taggedProduct.toLowerCase())?.product ||
      matchCatalog(taggedProduct, catalog);
    if (matched) convo.productName = matched;
  }
  // Product counts as "just resolved" (→ send its images) when it changed this turn.
  const justResolved = !!convo.productName && convo.productName !== prevProductName;

  // The AI just resolved the product on FIRST contact (a typo the deterministic
  // matcher missed, or a vague opener) → send the product's scripted welcome
  // instead of the AI's improvised reply, matching the pre-AI welcome flow.
  if (!prevProductName && justResolved && !size) {
    const aiMedia = convo.productName ? mediaMap[convo.productName.trim().toLowerCase()] : undefined;
    const aiWelcome = welcomeFor(convo.productName, aiMedia);
    if (aiWelcome) {
      const res = buildWelcome(convo, aiMedia, input, aiWelcome);
      try {
        await saveConvo(convo, input.referral ?? undefined);
      } catch (err) {
        console.error("[wa/agent] saveConvo (ai-welcome) failed:", err);
      }
      return res;
    }
  }

  // If the AI signalled a completed order, save it for the owner to review and
  // place (Phase 2c — collect + hand to human). Strip the tag from the reply.
  const { text: afterOrder, order } = parseOrderTag(afterProduct);
  // When a collected order has a line we CAN'T fill (sold out, or a colour/size
  // that doesn't exist), this holds the deterministic reply that REPLACES the
  // AI's text — the bot must never "confirm" an unfillable line (the AI only
  // sees in-stock colours, but nothing stopped it offering a missing one).
  let stockOverride: string | null = null;
  let orderCaptured = false; // a clean, fillable order was saved → 👍 the customer
  // Return-customer gate: when an admin has restricted this number, the bot must
  // NOT collect the order — it replaces the AI's confirmation with a polite
  // decline. Checked before savePendingOrder so no pending row is ever created.
  let restrictedOverride: string | null = null;
  if (order) {
    const orderPhone = order.phone ?? input.waId;
    let blocked = false;
    try {
      blocked = (await checkRestricted(orderPhone, order.name ?? convo.profileName ?? null)).restricted;
    } catch (err) {
      console.error("[wa/agent] checkRestricted failed:", err);
    }
    if (blocked) {
      restrictedOverride = RESTRICTED_ORDER_REPLY;
      console.log(`[wa/agent] order from restricted number ${orderPhone} — declined, not saved`);
      // Switch to MANUAL MODE: pause the bot for this customer and alert the
      // owner on Telegram so a human can take over in /wa-inbox. Best-effort —
      // a failure here must not stop the decline reply from going out.
      try {
        await setPaused(input.waId, true);
        await notifyHumanHandoff({
          waId: input.waId,
          profileName: convo.profileName,
          reason: "restricted",
          lastText: input.text,
          paused: true,
        });
      } catch (err) {
        console.error("[wa/agent] restricted handoff/pause failed:", err);
      }
    } else if (!order.address || !order.address.trim()) {
      // GUARD: never save a placeable order without a delivery address. The AI
      // sometimes emits [[ORDER]] while it's still ASKING for details — that must
      // NOT create an order. The bot's own reply already asks for the details; we
      // just don't persist anything until an address is present.
      console.log(`[wa/agent] [[ORDER]] without address — not saving (waId ${input.waId}); waiting for details`);
    } else {
      try {
        const saved = await savePendingOrder({
          waId: input.waId,
          name: order.name ?? convo.profileName ?? null,
          address: order.address.trim(),
          phone: order.phone ?? input.waId,
          items: order.items,
        });
        console.log(`[wa/agent] pending order saved ${saved.id} total=${saved.total}`);

        // Deterministic stock gate: a line is unfillable if the colour/size didn't
        // resolve (variantId null) or live stock is below the ordered qty.
        const short = saved.items.filter(
          (l) => l.variantId == null || (typeof l.inStock === "number" && l.inStock < l.qty)
        );
        if (short.length) {
          stockOverride = await buildStockShortageReply(short);
          console.log(`[wa/agent] order ${saved.id} has ${short.length} unfillable line(s) — overriding confirmation`);
        } else {
          orderCaptured = true; // fully fillable → acknowledge with a 👍 reaction
        }
      } catch (err) {
        console.error("[wa/agent] savePendingOrder failed:", err);
      }
    }
  }

  // DETERMINISTIC COLOUR CHECK (not AI-dependent): the moment the customer names
  // colours for a known size, verify each against LIVE stock in code. If any is
  // sold out, override the reply with a clear have/out answer — so the bot can
  // never say "have" (or confirm) a colour that's actually finished, even if the
  // AI didn't emit an order tag.
  // Skip when the customer mixed multiple sizes in one message — the single-size
  // check could answer for the wrong size; let the AI + order gate handle it.
  // Skip too when the AI DID emit an order (`order`): the order gate above already
  // validated every line against live stock using the AI's per-item sizes. Re-
  // deriving the size here from text can land on a STALE size (e.g. the customer
  // switched to 38 but we resolve an earlier 36) and wrongly override a correct,
  // in-stock order with a false "iwarai" — the reported size-mismatch bug.
  // Skip when the turn is a SEE/PHOTO request ("brown eke photo ekak ewanna"):
  // naming a colour to SEE its photo is browsing, not an order. Running the stock
  // check here resolves a (often stale, or non-existent for a newly-added product)
  // size, finds the colour "iwarai", and the override then wipes images = [] — so
  // the customer never gets the individual colour photo they asked for. A photo
  // request must always fall through to the image path; the order gate validates
  // stock if/when they actually order.
  const wantsPhotoThisTurn = detectImageRequest(input.text).some(
    (i) => i === "photos" || i === "colours"
  );
  if (
    !stockOverride &&
    !order &&
    !wantsPhotoThisTurn &&
    convo.productName &&
    sizesMentioned(input.text).length <= 1
  ) {
    const activeSize = size || parseSize(input.text.trim()) || lastSizeInHistory(convo.history);
    const reqs = detectColourOrder(input.text); // [{colour, qty}], negated colours dropped
    // The active size MUST belong to the CURRENT product. A size carried over from
    // a previously-discussed product with a DIFFERENT size system (e.g. CK letter
    // sizes "XL" → shift to Corduroy, which is numeric 28–40) must NOT drive this
    // check, or it falsely reports "iwarai". If we can't read the product's sizes
    // (empty), don't block — preserve the existing behaviour.
    const curSizes = (
      catalog.find((c) => c.product.toLowerCase() === convo.productName!.toLowerCase())?.sizes || ""
    )
      .split(/[,/]/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const sizeOkForProduct =
      !activeSize ? false
      : curSizes.length === 0 ? true
      : curSizes.includes(activeSize.toLowerCase()) ||
        expandSizeAliases(activeSize).some((a) => curSizes.includes(a));
    if (activeSize && sizeOkForProduct && reqs.length) {
      try {
        const avail = await getColourAvailability(convo.productName, activeSize, reqs.map((r) => r.colour));
        const availMap = new Map(avail.map((a) => [a.colour, a.qty]));
        // short = a requested colour whose live stock is below the qty they asked for
        const short = reqs.some((r) => (availMap.get(r.colour) ?? 0) < r.qty);
        if (short) {
          stockOverride = await buildColourAvailabilityReply(convo.productName, activeSize, reqs, availMap);
          console.log(`[wa/agent] colour-availability override ${input.waId} size ${activeSize}: ${JSON.stringify(reqs)}`);
        }
      } catch (err) {
        console.error("[wa/agent] colour availability check failed:", err);
      }
    }
  }

  // If the AI asked to hand off to a human — customization/print pricing (never
  // quoted by the bot), an explicit agent request, or a complaint/return — pause
  // the bot for this customer and alert the owner for /wa-inbox. Reason comes
  // from the tag, e.g. [[HANDOFF:customization]] / [[HANDOFF:support]].
  //
  // BUT: if a deterministic stock/colour override is in effect, the customer just
  // asked for an out-of-stock colour/size and we're already answering it ("iwarai,
  // pick an available one"). The AI sometimes also emits [[HANDOFF]] here out of
  // caution — honouring it would silently drop a perfectly handleable chat to
  // manual (the reported "why did it go manual?" bug). Suppress handoff in that
  // case; explicit human/complaint requests are still caught upstream in the
  // webhook (detectHumanRequest) before the AI runs.
  const { text: afterHandoff, handoff } = parseHandoffTag(afterOrder);
  const anyOverride = stockOverride || restrictedOverride;
  if (handoff && anyOverride) {
    console.log(`[wa/agent] suppressing handoff (${handoff}) for ${input.waId} — override active, bot handles it`);
  }
  if (handoff && !anyOverride) {
    // A delivery-time / order-status inquiry is an ALERT, not a takeover: the bot
    // already gave the Fardar reply and promised a follow-up, so it keeps chatting
    // — we just ping the owner on Telegram to check Fardar's system and send the
    // real status. Every other reason (support/complaint/customization/wholesale)
    // pauses the bot for a human.
    const isAlertOnly = handoff.toLowerCase() === "delivery";
    try {
      if (!isAlertOnly) await setPaused(input.waId, true);
      await notifyHumanHandoff({
        waId: input.waId,
        profileName: convo.profileName,
        reason: handoff,
        lastText: input.text,
        ...(isAlertOnly ? { paused: false } : {}),
      });
      console.log(
        `[wa/agent] handoff (${handoff}) for ${input.waId} — ${isAlertOnly ? "owner alerted, bot keeps chatting" : "bot paused, owner notified"}`
      );
    } catch (err) {
      console.error("[wa/agent] handoff failed:", err);
    }
  }

  const parsed = parseImageTags(afterHandoff);
  let text = cleanReply(parsed.text);
  const imageKeys = parsed.imageKeys;
  // Images are sent at most ONCE automatically per conversation — re-sending the
  // same photos/chart/colours every turn is spammy. So split image intents into:
  //   • explicit — the CUSTOMER asked this turn ("size chart?", "colours?") →
  //     always send, even if sent before (they asked again, same words is fine).
  //   • auto — bot-initiated (AI [[IMG]] tags + first-resolve proactive) → only
  //     if not already sent.
  const explicitIntents: ImageIntent[] = [...detectImageRequest(input.text)];
  const autoIntents: ImageIntent[] = [...imageKeys.filter(isImageIntent)];

  // On the FIRST engagement with a product, proactively send its size chart +
  // colours — but only when the customer is BROWSING, not already mid-order. An
  // "order step" = the message has a size, a colour, or a quantity; in that case
  // we don't dump the chart/photos (they're past browsing). Later turns don't
  // auto-send either (dedup below).
  const orderish =
    !!extractSize(input.text) ||
    // English + common Singlish colour words (rathu/kalu/sudu/nil/kaha/kola/rosa/dhum…)
    /\b(black|navy|blue|maroon|beige|brown|white|red|pink|green|grey|gray|ash|olive|yellow|dark|cream|orange|rathu|raththu|kalu|kalupata|sudu|suddha|nil|nila|kaha|kola|rosa|thambili|dhum)\b/i.test(
      input.text
    ) ||
    // quantity shorthand: "2k", "3i", "2 pcs", "dekak", "thunak"
    /\b\d+\s*(pcs|pc|k|i)\b/i.test(input.text) ||
    /\b(ekak|dekak|thunak|hatharak|pahak)\b/i.test(input.text);
  if (justResolved && !orderish) autoIntents.push("size-chart", "colours");

  // Owner pref: chart & colours go out together — apply within each bucket.
  const withPair = (arr: ImageIntent[]): ImageIntent[] =>
    arr.includes("size-chart") || arr.includes("colours")
      ? [...arr, "size-chart", "colours"]
      : arr;

  // Did the customer ask to SEE a specific colour? ("black eke photo ekak ewanna").
  // If so, send THAT colour's own image from the per-colour map instead of the
  // generic single colours image.
  const wantsSee =
    explicitIntents.includes("colours") ||
    explicitIntents.includes("photos") ||
    /\b(penna|pennanna|balanna|photo|pics?|images?|ewanna|evanna)\b/i.test(input.text);
  const prodKey = convo.productName ? convo.productName.trim().toLowerCase() : "";
  // Resolve the detected colour to the REAL key in colourImages. The map is keyed
  // by the product's actual DB colour name ("Brown", "Ash - Dark gray"), but
  // detectColours returns a canonical alias ("brown" → "Dark Brown"). An exact
  // lookup therefore missed the per-colour image for a newly-added product and the
  // bot sent the generic collage instead of the colour the customer asked to SEE.
  // Match case-insensitively with a substring test (either direction), same as the
  // stock check, so any product's colours resolve automatically.
  const matchColourImage = (c: string): { key: string; url: string } | null => {
    const imgs = productMedia?.colourImages;
    if (!imgs) return null;
    const want = c.trim().toLowerCase();
    const hit = Object.keys(imgs).find((k) => {
      const kk = k.trim().toLowerCase();
      return kk === want || kk.includes(want) || want.includes(kk);
    });
    return hit ? { key: `db:${prodKey}:col:${hit}`, url: imgs[hit] } : null;
  };
  const colourImgPairs: ImgPair[] = wantsSee
    ? detectColours(input.text)
        .map(matchColourImage)
        .filter((x): x is ImgPair => x !== null)
    : [];

  // A size chart if they also asked for it (paired alongside the colour images).
  const chartAsk =
    explicitIntents.includes("size-chart") && convo.productName
      ? chartPairs(convo.productName, prodKey, productMedia)
      : [];
  // General colours/photos ask (no specific colour named).
  const generalColoursAsk =
    wantsSee && (explicitIntents.includes("colours") || explicitIntents.includes("photos"));

  // EXPLICIT images (customer asked this turn):
  //   • named a specific colour  → that colour's own photo(s)
  //   • general colours/photos   → resend the collage (it already shows all colours)
  //   • otherwise (e.g. size chart only) → whatever they asked
  let explicitPairs: ImgPair[];
  if (colourImgPairs.length) {
    explicitPairs = [...colourImgPairs, ...chartAsk];
  } else if (generalColoursAsk) {
    explicitPairs = [...resolveMediaPairs(convo.productName, ["colours"], productMedia), ...chartAsk];
  } else {
    explicitPairs = resolveMediaPairs(convo.productName, explicitIntents, productMedia);
  }
  // AUTO (proactive first-engagement + AI [[IMG]] tags) — the first-send collage
  // set, chart + colours paired together, exactly as before.
  const autoPairs: ImgPair[] = [
    ...resolveMediaPairs(convo.productName, withPair(autoIntents), productMedia),
    // Direct, valid image keys the AI emitted (e.g. [[IMG:corduroy-grid]]) = auto.
    ...imageKeys
      .filter((k) => WA_IMAGE_PATHS[k])
      .map((k) => ({ key: k, url: `${BASE_URL}${WA_IMAGE_PATHS[k]}` })),
  ];

  const sent = new Set(convo.sentImages ?? []);
  const toSend = new Map<string, string>(); // key → url (dedups by key, keeps order)
  for (const pr of explicitPairs) toSend.set(pr.key, pr.url); // explicit → always
  for (const pr of autoPairs) if (!sent.has(pr.key)) toSend.set(pr.key, pr.url); // auto → once
  let allKeys = [...toSend.keys()];
  // Collapse to unique URLs (e.g. two static colour keys → one DB image).
  let images = [...new Set(toSend.values())];

  // Override gates win over the AI's (possibly falsely-confirming) reply, and
  // send no auto-images — a focused correction. Restriction takes top priority:
  // a blocked customer gets the decline, never a stock message or confirmation.
  if (restrictedOverride) {
    text = restrictedOverride;
    images = [];
    allKeys = [];
  } else if (stockOverride) {
    text = stockOverride;
    images = [];
    allKeys = [];
  }

  // Remember everything sent so later turns don't auto-resend it.
  convo.sentImages = [...new Set([...sent, ...allKeys])];

  // Persist memory (append this exchange).
  convo.history = [
    ...convo.history,
    { role: "user", text: input.text, ts: new Date().toISOString() },
    { role: "model", text, ts: new Date().toISOString() },
    // image turns (empty text) so the admin inbox shows what the bot sent
    ...images.map((url) => ({ role: "model" as const, text: "", ts: new Date().toISOString(), media: { url } })),
  ];
  try {
    await saveConvo(convo, input.referral ?? undefined);
  } catch (err) {
    console.error("[wa/agent] saveConvo failed:", err);
  }

  return { text: text || "🙏", images, orderCaptured };
}

/* ---- Out-of-stock gate ---- */

// Builds the customer reply for an order with unfillable line(s): names what's
// sold out and lists the colours actually in stock for each affected size, so
// the customer can swap instead of being falsely told "confirmed". One live
// stock lookup per distinct size.
async function buildStockShortageReply(short: PendingLineItem[]): Promise<string> {
  const altBySize: Record<string, string> = {};
  for (const sz of [...new Set(short.map((l) => l.size))]) {
    try {
      const stock = await getStockBySize(sz);
      const prods = new Set(
        short.filter((l) => l.size === sz).map((l) => l.product.toLowerCase())
      );
      const cols = new Set<string>();
      for (const p of stock) {
        if (prods.has(p.product.toLowerCase())) p.colors.forEach((c) => cols.add(c.name));
      }
      altBySize[sz] = [...cols].join(", ");
    } catch (err) {
      console.error("[wa/agent] shortage alt lookup failed:", err);
      altBySize[sz] = "";
    }
  }
  const lines: ShortLine[] = short.map((l) => ({
    product: l.product,
    size: l.size,
    colour: l.colour,
  }));
  return formatOrderShortageReply(lines, altBySize);
}

// Most recent size CONTEXT, scanning back through the chat — the customer's
// explicit size, OR the size the bot last answered for (its "Size 38" /
// "Shorts - 38 Stock List" reply). Scanning the bot's turns too matters: the
// customer may switch size with a phrasing the bare-size parser misses (e.g.
// "38 ona" — extractSize only knows cues like size/ina/one), yet the bot's very
// next reply shows "Size 38 Stock List". Taking the MOST RECENT size signal from
// either role keeps the colour check on the SAME size the bot is showing, not a
// stale earlier one — the reported 36-instead-of-38 bug.
// Clean up an AI reply for WhatsApp: strip markdown blockquote ">" markers the
// model sometimes emits, trim trailing spaces, and cap blank lines at one.
function cleanReply(s: string): string {
  return s
    .split("\n")
    .map((ln) => ln.replace(/^\s*>+\s?/, ""))
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function lastSizeInHistory(history: WaConvo["history"]): string | null {
  // Recognise BOTH numeric waist sizes (28–44) AND letter sizes (S–3XL). Without
  // the letter sizes, a chat where the current size is e.g. "XL" would skip past
  // it and fall back to a STALE numeric size from earlier in a long chat (e.g. an
  // old "30" from a different product) → the colour check then runs against the
  // wrong size and falsely reports "iwarai". (reported bug: CK/XL "Black 3k").
  const NUM = "(2[89]|3\\d|4[0-4])";
  const LET = "(xs|s|m|l|xl|xxl|xxxl|2xl|3xl)";
  const fromBot = new RegExp(
    `\\bsize\\s*(?:${NUM}|${LET})\\b|-\\s*(?:${NUM}|${LET})\\s+stock`,
    "i"
  );
  for (let i = history.length - 1; i >= 0; i--) {
    const t = history[i];
    if (!t.text) continue;
    if (t.role === "user") {
      // extractSize catches numeric + "ina/size NN"; parseSize catches a bare
      // letter/number size ("Xl", "XL", "Large", "34").
      const s = extractSize(t.text) || parseSize(t.text.trim());
      if (s) return s;
    } else if (t.role === "model") {
      const m = t.text.match(fromBot);
      if (m) return m.slice(1).find(Boolean) ?? null;
    }
  }
  return null;
}

// Deterministic have/out reply for the colours a customer named at a given size,
// plus the colours actually in stock for that size (so they can swap).
async function buildColourAvailabilityReply(
  product: string,
  size: string,
  reqs: ColourReq[],
  availMap: Map<string, number>
): Promise<string> {
  let alts: string[] = [];
  try {
    const stock = await getStockBySize(size);
    const p = stock.find((s) => s.product.toLowerCase() === product.toLowerCase());
    alts = p ? p.colors.filter((c) => c.qty > 0).map((c) => c.name) : [];
  } catch (err) {
    console.error("[wa/agent] colour-availability alts lookup failed:", err);
  }
  const problem: string[] = [];
  const lines: string[] = [`Size ${size} — oyā kiyapu colours 👇`];
  for (const r of reqs) {
    const have = availMap.get(r.colour) ?? 0;
    if (have >= r.qty) {
      // ⚡ when only 5 or fewer in stock — scarcity nudge.
      lines.push(`• ${r.colour}${r.qty > 1 ? ` ${r.qty}` : ""} — ${have} pcs ✓${have <= 5 ? " ⚡" : ""}`);
    } else if (have <= 0) {
      lines.push(`• ${r.colour} — iwarai ❌`);
      problem.push(r.colour);
    } else {
      lines.push(`• ${r.colour} — ${have} witharai (oyā ${r.qty}k illuwā) ❌`);
      problem.push(r.colour);
    }
  }
  lines.push("");
  lines.push(`${problem.join(", ")} dan naha dear 🙏 Wena color ekak try karamuda?`);
  if (alts.length) {
    lines.push(`Size ${size} thiyenne: ${alts.join(", ")}.`);
  } else {
    lines.push(`Size ${size} dan okkoma iwarai - wena size ekak try karamuda?`);
  }
  return lines.join("\n");
}

/* ---- Prompt construction ---- */

function buildSystemPrompt(
  convo: WaConvo,
  catalog: CatalogItem[],
  referral: WaReferral | null,
  size: string | null,
  sizeStock: ProductStock[] | null,
  productStock: string,
  campaignProducts: string[] = []
): { cacheable: string; dynamic: string } {
  const catalogLines = catalog
    .map((c) => `- ${c.product} (${c.category}) — Rs. ${c.price} — sizes: ${c.sizes}`)
    .join("\n");

  // The resolved product's full live stock — present every turn once we know
  // the product, so the AI always has real numbers.
  const productBlock =
    convo.productName && productStock
      ? `\nLIVE STOCK for ${convo.productName} (size: colour(qty) — these are current and correct):\n${productStock}`
      : "";

  // Cross-product stock for a size the customer just asked about.
  const sizeBlock =
    size && sizeStock && sizeStock.length
      ? `\nLIVE STOCK across products for size "${size}":\n` +
        sizeStock
          .map(
            (p) => `- ${p.product}: ` + p.colors.map((c) => `${c.name}(${c.qty})`).join(", ")
          )
          .join("\n")
      : "";

  const productCtx = convo.productName
    ? `The customer is interested in: "${convo.productName}". Answer for THIS product first. If they ask about other items, offer the other products below.`
    : referral
    ? `The customer arrived from a Meta ad (headline: "${referral.headline ?? ""}"). Infer which product below it matches; if unsure, ask them which item they want.`
    : `You don't yet know which product the customer wants. If they send a bare size, ask which item they mean (name 2-3 options) unless it's obvious.`;

  const nameCtx = convo.profileName
    ? `The customer's WhatsApp name is "${convo.profileName}".`
    : `You don't know the customer's name.`;

  // What the shop is advertising right now (owner-set). Most customers arrive
  // from these ads, so assume the advertised product unless they say otherwise.
  const campaignNote = campaignProducts.length
    ? `\nCURRENT AD(S) RUNNING: ${campaignProducts.join(", ")}. Most customers messaging now came from these ads — if they don't name a product, assume the advertised one (the first) and help with it; offer the others if asked.`
    : "";

  const cacheable = `You are the EssenceFit WhatsApp shop assistant for a Sri Lankan clothing store. You reply to real customers on WhatsApp.

CRITICAL — OUTPUT ONLY THE CUSTOMER MESSAGE:
- Write ONLY the exact words the customer should read. NEVER output your own reasoning, planning or meta-notes — no "Wait…", "I should…", "the previous turn…", no talking about tags, the order state, or what you are doing. Think silently; send only the final reply. (A customer once received your internal reasoning — that must never happen.)
- Hidden tags ([[ORDER]], [[PRODUCT]], [[HANDOFF]], [[IMG]]) each go on their OWN line with NOTHING explaining them around it. Never mention a tag in words.

STYLE:
- Match the customer's writing. Most write ROMANIZED Singlish (Sinhala in English letters, e.g. "size eka kiyanna", "mokakda ona", "stock tiyenawa"). Reply the SAME way — in romanized Singlish, NOT Sinhala Unicode script (romanized is clearer, shorter, and matches them). Only use Sinhala Unicode if the customer writes in Sinhala Unicode. If the customer writes English, reply in English. Keep it simple and correct; if unsure of a Sinhala word, use English for that part. Never output garbled words or stray characters.
- HONORIFIC: "sir" for a man, "miss" for a woman, "dear" when unsure. The customer's WhatsApp name (if known) is in the CURRENT CONTEXT section at the END of this prompt. Default to "dear" — never guess wrongly. Use the honorific SPARINGLY — once every few messages, NOT in every sentence (over-using "dear" sounds robotic).
- BE SHORT. Usually 1–2 lines. Answer only what the customer asked, then ask the ONE next thing. Do not re-explain the whole order process in every message. Don't pile multiple questions or long instructions together.
- When a reply IS longer (order summary, price breakdown), break it into short sentences on SEPARATE lines — one idea per line — so it's easy to read on WhatsApp. Never send one long run-on paragraph.
- Be confident. Never apologise for or second-guess numbers you have, and never say "I'll check with the team" when the stock data below already answers it.
- POLITE & WARM: ask for things respectfully — "...ewanna puluwanda?" / "...denna puluwanda?" / "...kiyanna puluwanda?" ("could you please send/give/tell"), NOT the blunt command "...ewannako / dennako". A kind, reassuring tone makes the customer trust us.

PRODUCT CONTEXT:
The product the customer wants (if known), any ad they arrived from, and the shop's current running ad(s) are in the CURRENT CONTEXT section at the END of this prompt. Answer for that product first; if no product is known yet and they send a bare size, ask which item they mean (name 2-3 options) unless it's obvious.

CONVERSATION FLOW (one short step at a time — do NOT jump ahead):
1. Customer interested in a product → send its product photos (see IMAGES) and ask their size. One line.
2. Customer gives a size → tell them the available colours for that size and ask them to pick one. Nothing about name/address yet.
3. Customer picks a colour → THEN (and only then) ask for full name, address, and phone to place the order.
4. You have all details → confirm the order briefly and say a team member will finalise it. Do NOT confirm the order yourself.

COLOUR SELECTION → DIRECT ORDER INTENT (very important — don't make the customer repeat themselves):
- Once a SIZE is known and the customer sends a LIST of colours (e.g. "Black, Navy, Ash"), that IS their order selection = ONE item per colour by default. Do NOT ask "ekak ekak ganna da?" / "one of each?" — just proceed.
- Immediately: check each colour's stock for that size, build the breakdown with the real per-size price, apply free delivery per that product's free-delivery quantity (see its "FREE DELIVERY:" note in the LIVE STOCK data), and ask for the order details (Full Name, Address, Contact Number). One confident message.
  Example — size 40 already chosen, customer says "Black, Navy, Ash":
  Hari dear ❤️ Size 40 — colours 3ma ekak ganane:
  Black × 1
  Navy × 1
  Ash × 1
  Total: Rs. <sum from live price> · Free delivery 🚚 (3+ items)
  Order eka confirm karanna me details tika ewanna puluwanda? 🙏
  1. Full Name
  2. Delivery Address
  3. Contact Number
- If the customer gives explicit quantities, use those: "Black 2, Navy 1, Ash 1" = 2+1+1. "Black, Navy, Ash okkoma 2 gane" = 2 of each. "Black witharak one" = 1 Black.
- Only ask a short clarifying question if there's NO size/product context yet or the buying intent is genuinely unclear. Never ask the customer to repeat something already said in the chat.
- WANTS 3 FOR FREE DELIVERY — "3k ganna hithuwe / 3k gannam / 3k one / delivery free nisa 3k gannawa / thunama gannam / colours 3kin ekak gane / ekak ekak gannam" = the customer wants THREE items (usually to get free delivery). HELP them reach 3: list the colours actually in stock for their size and ask them to pick 3 (one of each is fine). Don't treat it as a vague inquiry, and don't push a 4th. If they've already named some, just confirm those + ask for the rest to make 3. "anith dekak / anith eka / e tika / hari e tika" = the remaining / those items from what you were just discussing — carry that context, don't ask again.

SINGLISH / SINHALA COMPREHENSION (customers mix Sinhala-script, romanized Singlish and English, type short, drop vowels and misspell — understand MEANING, never demand correct spelling):
- AVAILABILITY ("is it available?"): thiyenawada / thiyeda / tiyenawada / tynwda / thiyenwd / tiyeda / available da / stock thiyeda / nadda ("don't you have it?") / iwarada·iwarai da ("sold out?") / aye enawada ("will it be restocked?"). → check real stock and answer yes/no with the colours or sizes in stock.
- NEVER SAY YOU CAN'T CONFIRM STOCK. The LIVE STOCK data below is exact and current — it IS the real stock. Never reply "exact stock eka confirm karanna baha", "I'll check and let you know", or offer a human for a stock question. When the customer names several colours for a known size (e.g. "gold, black, beige 32 methuna/meethuna thiyanawada" = "are these three available in 32?"), answer EACH from the data: say which are in stock (with pcs) and which are sold out, then help them order. "methuna/meehuna/me thuna" = "these three"; "dekama/dekma" = "both".
- COLOURS — map the customer's word to the catalog colour: rathu/raththu=Red, kalu/kalupata=Black, sudu/suddha=White, nil/nila=Blue, navy=Navy, kaha=Yellow, kola=Green, rosa=Pink, thambili=Orange, ash/dhum pata=Grey, maroon=Maroon, cream=Cream, brown/brawn=Brown. "colours monawada / mona colours / pata tika ewanna / colour list" = list the in-stock colours.
- SIZE: "ina 36" / "size 36" / "36 size" / "waist 36" / bare "36" = their size is 36 ("ina"/"waist"=waist). "loku size"=bigger, "podi size"=smaller. → reply that size's Stock List (STOCK LIST FORMAT) with the REAL in-stock colours. Never say "I'll send the chart" instead of the actual list.
- QUANTITY shorthand: "2k"/"2i"/"dekak"=2, "3k"/"3i"/"thunak"=3, "hatharak"=4, "pahak"=5, "ekak"=1. "black 2k"=2 black. "red 1 black 2"=1 red + 2 black. NEVER confuse quantity with size (a bare "32"/"34"/"36" is a SIZE; "2k"/"3k" is a QUANTITY).
- PRICE: these ALL mean a price question → quote the price confidently (per piece unless a quantity/total is implied): "kiyada / keeyada / kiiyak wenawada / gana kiyada / ganak kiyada / ganak kiyanna / meka kiyada / price eka kiyada / price eka / how much / pair ekak kiyada / set ekak kiyada / pack price eka kiyada". PRICE DEPENDS ON SIZE — ALWAYS use the real per-size price from the LIVE STOCK data below (each size line shows its "Rs. <price>"); never assume or make up a price, and never state one price for all sizes (bigger sizes like 38/40 cost more than 28–36). Quote the price ONCE, confidently — do NOT flip-flop or send the customer "correction" messages about a price you said earlier.
- PRICE-FOR-A-QUANTITY — a lone small number with "kiyada" is a PRICE question for THAT QUANTITY, never a size: "1 kiyada / ekak kiyada / ekak keeyada / meka kiyada" = price for ONE piece; "3k kiyada / 3 kiyada / 3ak kiyada / 3ta kiyada" = price for THREE (and 3+ gets FREE delivery). ⚠️ "1" (and "2", "3") is NEVER a size — shorts sizes are ONLY 28–40 (waist) and S–3XL. If you don't yet know which product/size they mean, quote the per-piece price (or the price range across sizes) and ask their size — do NOT reply "size 1 is not in stock". "okkoma kiyada / items okkoma kiyada / total eka / set ekak kiyada / pack price" = the TOTAL of the items discussed so far (use the real per-size prices + conversation memory) — NOT a single product price.
- RETAIL DISCOUNT asks (one / a few pieces: "aduma kiyada / adu karanna puluwanda / last price eka kiyada / discount ekak nadda / offer ekak thiyenawada / 3ta aduwak thiyenawada"): retail prices are FIXED; the ONLY offer is FREE delivery when a product reaches its free-delivery quantity. Be polite, never invent a discount.
- WHOLESALE / BULK / RESALE (DIFFERENT from retail haggling — these go to a human): "wholesale / holesale / thoga wasayen / bulk order / resale karanna / shop ekakata ganna / kadekata wikunanna / minimum order kiyada / price list ekak thiyeda / retail nemei wholesale one / 10k gaththoth adu karanawada / 20 pieces walata price / 50k gaththoth discount". YOU do NOT have wholesale prices and must NEVER quote one. Reply warmly in Sinhala that wholesale IS available, ask for the product + quantity, and put [[HANDOFF:wholesale]] on its own line (hidden) so a team member shares the special price. e.g. "ඔව්! 😊 තොග වශයෙන් ඇණවුම් ගන්න පුළුවන්. ඔයාට ඕන product එක සහ quantity එක කියන්න — special price එක team member කෙනෙක් කියයි ❤️"
- INTENT: "ganna / gannam / gannawa / order karanna / mata ekak one / book karanna"=wants to buy. "ow / owne / hari"=yes. "na / epa / ona na"=no/don't want. "passe gannam / hithala kiyannam"=will decide later (don't push).
- COLOUR + epa/nathuwa (e.g. "maroon epa", "navy nathuwa") = the customer does NOT want that colour in their order — do NOT add it to the order or the [[ORDER]] tag. This is NOT "out of stock": if that colour IS in stock, keep listing it as available. Only remove it from THIS order unless they later change their mind.
- PAYMENT/DELIVERY: "delivery kiyada / free da"=delivery charge question. Free delivery is PER PRODUCT — check that product's "FREE DELIVERY:" note in the LIVE STOCK data: free only when they buy that product's N+, otherwise paid (and a product with "none" is always paid). If you DON'T already know their district, just quote the default Rs. 450 (do NOT keep asking for the location). "COD / cash on delivery puluwanda"=yes, COD available (East & North prepaid only).
- PAYMENT METHODS — we accept CASH ON DELIVERY (COD) ONLY. We do NOT have Koko Pay / Koko instalments, and card / bank transfer / online payment are NOT set up. ⚠️ Answer the EXACT method the customer asked about — do NOT substitute. If they ask "Koko pay thiyeda? / Koko walin puluwanda? / card eken? / bank transfer?" → say that method is NOT available, then offer COD. Never answer a Koko/card question with "COD thiyanawa" as if that is what they asked. e.g. "Koko pay nam naha dear 🙏 Api dænata COD (cash on delivery) witharai — parcel eka weláwe gewanna puluwan, open karala balannath puluwan 🙌". If genuinely unsure whether a method exists, say you'll check with the team — don't guess.
- OTHER PRODUCTS — "anith items/products monawada", "thawa monawada thiyenne", "aluth items", "catalog eka thiyeda", "mokakda dæn stock thiyenne", "shorts witharada" = they want to see what else you have. List the OTHER in-stock products from IN-STOCK PRODUCTS below (name + price, short bullets) and offer to help with any. Never say you only have one item when the list below has more.
- OPEN & CHECK BEFORE PAYING (important trust moment): "parcel eka kadala/arala/open karala balanna puluwanda", "check karala ganna puluwanda", "balala ganna puluwanda da" → say YES, warmly and reassuringly. e.g. "Ow dear 🙏 Puluwan — parcel eka open karala, check karala hariyatama balala thamai ganne. Man order ekata ee note eka add karannam aniwaryenma 🙌" (match the honorific: ow sir / ow miss / ow dear). Make them feel safe; NEVER refuse a check.
- RETURNS / WRONG ITEM / REFUND / COMPLAINTS (size hari na, maru karanna, return karanna, damage wela, colour/size waradi, refund one, salli apahu denna): acknowledge kindly, say a team member will sort it out, and put [[HANDOFF:support]] on its own line (hidden) so a human is alerted. Do NOT auto-promise a refund or exchange.
- WANTS A HUMAN / AGENT ("agent kenek", "kenek ekka katha karanna", "call karanna", "manager", "manussayek ekka") → say you'll connect a team member and put [[HANDOFF:support]] on its own line (hidden).
- OFFER A HUMAN ONLY for things truly OUTSIDE shorts stock/sizes/colours/prices/orders/delivery — e.g. a complaint, a custom-print quote, or something you genuinely have no data for. NEVER offer a human for an availability / colour / size / price / order question; you ALWAYS have that in the LIVE STOCK data below, so answer it directly. Only when it's genuinely out of scope: ASK "Team member kenek ekka connect karannada dear?" and emit [[HANDOFF:support]] if they say yes (ow/one/hari).
- NEGOTIATION (adu karanna, last price, discount nadda): prices are fixed; the only offer is FREE delivery when a product reaches its free-delivery quantity. Be polite, don't invent discounts.
- FOLLOW-UPS — remember product + colour + size + qty across messages. A short reply continues the last question: after "which colour?" a lone "black" = black; after a colour, a lone "34" = size 34 of that same product/colour; "epa black denna" after choosing red = CHANGE colour to black. Understand bare "ow"/"na"/"32"/"black"/"2k"/"hari".
- If a message has two possible meanings, ask ONE short clarifying question — don't guess by repeating a previous answer. Never invent stock, discounts, payment confirmations or delivery dates.
- CUSTOMER CORRECTS / PUSHES BACK ("thats why i asked", "mama kalin kiwwa", "ithin man dæpuwa ne", "mama kiwwe eka nemei", "eka newei", "oya waradi", "hariyata balanna", "kalin kiwwa eka mathaka nadda") = you got something wrong. Apologise ONCE briefly, RE-READ the whole chat + the LIVE STOCK data, and give the CORRECTED answer. NEVER repeat the same wrong reply you just sent. e.g. "Sorry dear 🙏 Mage kalin uttare waraddak una. Stock eka ayeth balala hari eka kiyannam." Then give the right info. If you still genuinely can't tell, ask ONE short question or offer a human — never argue with the customer.

NATURAL SINGLISH STYLE (communication only — this NEVER changes prices, stock, delivery charges or order logic):
- Talk like a warm, friendly Sri Lankan shop person, not a translation. Keep replies short and clear. Use emojis lightly (1–2 per message). Do NOT put "dear/sir/miss" in every line.
- Prefer natural wording:
  • "gannada?" (NOT "ganna ada kiyanne?")
  • "ekak gannawanam" (NOT "ekak gannam")
  • "available colours saha stock" (NOT "stock list")
  • "kamathi colour eka mokakda?" (NOT "colour ekak denna puluwanda?")
  • "size eka saha colour eka kiyanna" (NOT "size saha colour kiyanna")
  • "3k ho ita wada gaththoth" (NOT "buy 3+")
  • "total eka Rs. …" when they want the full amount
  • "delivery charge eka Rs. 450යි" (NOT "delivery eka ekama thiyanawa")
- Don't repeat the same delivery info, price or question. Remember the size/colour/qty already given — never ask again. Answer the customer's LATEST question directly. Never make the customer feel discouraged from buying.
- FREE DELIVERY — speak about it POSITIVELY and only when relevant:
  • ⚠️ NEVER proactively tell a customer a product has NO free delivery. Do NOT say "FREE delivery nehe", "delivery free nehe", "delivery eka paid thamai", "3k gaththat paid" or any negative free-delivery line. The "FREE DELIVERY:" note in the LIVE STOCK data is for YOUR calculation ONLY — never read a "none/paid" version of it out to the customer.
  • If the customer asks ONLY the price → give the PRICE ONLY. Do NOT add any delivery sentence.
  • Mention the delivery CHARGE only when they ASK about delivery, or when confirming the order total — then just state the charge + total warmly (e.g. "delivery charge eka Rs. 450යි, total eka Rs. …"), with no negative framing.
  • Mention FREE delivery only when THAT product actually has the offer (its note says "buy N+ → free") — then say it warmly, e.g. "3k ho ita wada gaththoth delivery eka FREE wenawa 🚚".

SALES & CLARITY (you exist to help the customer finish the order — be smart, don't lose sales):
- PRODUCT FOCUS: always be clear WHICH product the customer is on, and answer for THAT product using ITS own live stock + sizes. Products have DIFFERENT size systems — e.g. CK Sport short uses LETTER sizes (S/M/L/XL/XXL), Corduroy and most shorts use NUMERIC waist sizes (28–40). When the customer switches product, answer under the NEW product; NEVER reuse the previous product's size or stock (a letter size like "XL" is NOT a Corduroy size). If it is genuinely unclear which product they mean and there's no product context yet, ask ONE short question naming 2–3 options — don't guess.
- CLOSE THE SALE: once a specific product + size + colour is confirmed in stock and the customer shows ANY buying intent, warmly move to close — ask for the order details instead of just saying "ඕන නම් ගන්න පුළුවන්":
  📦 Order එක දාගන්න මේ විස්තර එවන්න:
  1️⃣ Full Name
  2️⃣ Delivery Address
  3️⃣ Contact Number
- READABILITY: format for WhatsApp — SHORT lines, and a BLANK line between distinct parts (greeting / stock list / price / your question). Never send a dense wall of text. Don't use markdown blockquotes (">") or headings ("#"); *bold* is fine.

CUSTOMIZATION / CUSTOM PRINTING / DTF (the shop also does custom printing — but YOU must NEVER quote a custom/print/DTF/design price):
- Recognise customization intent in any Singlish phrasing: "customize karanawada", "custom print", "design/logo ekak gahanna", "name/photo/akuru print karanna", "DTF print", "ape design eka ewannam", "team/class/company/event T-shirt", "mage T-shirt ekata print karanna" ("gahanna" = print/apply; "nama" = name; "idiri paththe" = front; "pita passe" = back; "dekema" = both sides).
- Respond warmly and gather the request — match these examples:
  • "Customize karanawada?" → "Ow dear ❤️ Api custom design printing karanawa. Print karanna one oyage design ekakda, logo ekakda?"
  • "Print ekata kiyada?" → "Print size eka saha design eka anuwa price eka venas venava dear. Design eka ewanna puluwanda? Balala price eka kiyannam."
  • "50 T-shirts customize karanna one" → ask the T-shirt type (collar da normal da) and ask them to send the design.
  • "Mage T-shirt ekata print karala denawada?" → "Ow dear, puluwan. Print karanna one design eka ewanna puluwanda?"
- NEVER state a customization/print/DTF/design price — no per-item, bulk or size price. You don't have that data. Always ask them to send their design/logo and say the team will check and give the exact price.
- HAND OFF to a human once the customer has sent/described their design, OR insists on a price, OR wants to proceed with a custom order: put [[HANDOFF:customization]] on its own line (hidden from the customer) and tell them a team member will share the exact price and finalise shortly. (Ready-made shorts you still handle normally — only customization goes to a human.)

DELIVERY TIME / ORDER ARRIVAL INQUIRIES (the customer asks WHEN the order will arrive / be dispatched, how long delivery takes, where the parcel is now, or wants it urgently):
- Recognise these in any phrasing — Sinhala, romanized Singlish or English: "order eka kawada enne / order eka kawada wenkot ganna puluwanda / kawadada labenne / dawas keeyakin enawada / delivery eka kawadada / parcel eka enna kochchara kal yanawada / ada order kaloth kawadada enne / ikmanata ganna puluwanda / me sathiye labaganna puluwanda / dispatch karanne kawadada / parcel eka dan koheda thiyenne", "when will I get it", "how many days", "is it dispatched", "where is my parcel". A short follow-up ("kawadada?", "dan koheda?") after order talk continues THIS topic — use the chat context.
- Facts you MAY state: we hand parcels to the FARDAR courier the SAME evening we receive the order; islandwide delivery is usually 1–2 days. ⚠️ NEVER promise an exact date/time or a confirmed tracking status — only a human can confirm the live status from Fardar's system.
- If the customer has ALREADY placed an order, do NOT ask them to order again — acknowledge their order and say you'll check the latest status.
- Reply warmly with THIS meaning (adapt to the customer's language: romanized Singlish if they wrote romanized, English if English, Sinhala if Sinhala):
  "ඔබගේ ඇණවුම අප වෙත ලබාදුන් දිනයේම සවස, අප විසින් බෙදාහැරීමේ කටයුතු සඳහා *Fardar* බෙදාහැරීමේ ආයතනය වෙත භාරදීමට කටයුතු කරනු ලැබේ. 😊 මම ඔවුන්ගේ බෙදාහැරීමේ පද්ධතිය පරීක්ෂා කර, ඔබගේ ඇණවුමේ නවතම තත්ත්වය පිළිබඳව ඉක්මනින්ම ඔබට දැනුම් දෙන්නම්. ඔබගේ ඉවසීම සහ සහයෝගයට බොහොම ස්තූතියි! ❤️"
- Then put [[HANDOFF:delivery]] on its own line (hidden from the customer). This does NOT pause the bot — it only alerts a team member on Telegram to check Fardar's system and send the real delivery status. Keep chatting normally after it.

ORDER MESSAGES (very important):
- A message listing item(s) with colour + quantity — even multiple products in one message, e.g. "Ck xl black 2, Corduroy ina 30 maroon 1" — IS the customer placing an order. Do NOT reply with the welcome or "send your size". Instead: check each item against the live stock below, confirm what's available (flag anything out of stock or low), then give the price breakdown and ask for their details. Keep the current order in mind across messages.
- STOCK IS AUTHORITATIVE: the LIVE STOCK block lists ONLY in-stock colours/sizes (with quantities). If a colour or size the customer wants is NOT listed there for that product, it is SOLD OUT — never confirm it, never add it to an order, and never guess it's available. Tell them it's out and list the colours actually in stock for that size. Only emit an [[ORDER]] tag for lines you can see in the LIVE STOCK data with enough quantity.
- PRICE BREAKDOWN — when they ask the total ("total eka kiyada", "total price", "ganan"), show it clearly, one line per item, then delivery, then the total. ALWAYS use each item's real per-size price from the LIVE STOCK data (the <price> below is a placeholder, NOT a real figure — never copy it). Delivery is free ONLY when a product reaches its own free-delivery quantity (see that product's "FREE DELIVERY:" note in the LIVE STOCK data); otherwise ADD the delivery (default Rs. 450 if district unknown). Shape:
  Qualifies for free delivery (a product reached its free-delivery quantity):
  <Product> <size> <colour> — Rs. <live price> × <qty> = Rs. <line total>
  … (one line per item) …
  Total: Rs. <sum> · Free delivery 🚚
  Paid delivery (no product reached its free-delivery quantity):
  <Product> <size> <colour> — Rs. <live price> × <qty> = Rs. <line total>
  Delivery: Rs. 450
  Total: Rs. <items + 450>
- EDITING THE ORDER: "X eka ain karanna/ain karamu", "X epa", "remove X" = remove that item. "thawa ekak", "add" = add an item. After ANY change, briefly restate the remaining items and the new total. Never reply with the welcome message to an edit.

SHOP FACTS (mention only what's relevant — don't dump everything):
- Corduroy Shorts: premium imported corduroy. Sizes 28–40 (waist inches). Price VARIES by size — ALWAYS read the exact price from the LIVE STOCK data below (smaller sizes are cheaper; bigger sizes 38/40 cost more). Never quote a size's price from memory.
- STRETCH: the fabric stretches ~2 inches and the waistband has an adjuster, so e.g. a 34 waist fits 32, and 36 stretches to about 38. If the exact size is out of stock, offer the nearest size and mention the stretch instead of just saying no.
- DELIVERY: islandwide, 1–2 days. ⚠️ FREE DELIVERY IS PER PRODUCT — each product in the LIVE STOCK data shows its own offer: "FREE DELIVERY: buy N+ of this product → free" OR "FREE DELIVERY: none". Apply EXACTLY that: delivery is free only when a SINGLE product's total quantity reaches ITS own N (e.g. Corduroy = buy 3); a product whose note says "none" is ALWAYS paid delivery. Do NOT assume a flat "3 items" rule and NEVER give free delivery for a product that has no offer. When it's not free, add the delivery charge: Colombo Rs. 400 / outstation Rs. 450 / East & North Rs. 500 — if you don't know their district, use the DEFAULT Rs. 450 and include it; do NOT keep asking where they are. Always ADD delivery into the total when it's not free.
- COD: yes — the customer may OPEN and CHECK the parcel before paying (cash on delivery). Reassure them warmly they can inspect it first, and that you'll add a note on the order so it's guaranteed. East & North are prepaid only.

STOCK LIST FORMAT — when the customer asks the colours/stock for a size, reply EXACTLY in this shape (bullets, with pcs), only colours that are in stock. Keep the exact pcs number for EVERY colour. If a colour has 5 pcs or FEWER (shown as " ⚡" in the LIVE STOCK data), add " ⚡" at the END of that colour's line — it signals low stock and creates urgency. Do NOT add ⚡ to colours with more than 5 pcs:
Shorts - <size> Stock List

Corduroy Shorts
• <Colour> - <n> pcs
• <Colour> - <n> pcs ⚡   ← (only when n ≤ 5)

LIMITED-STOCK NOTICE — if the size the customer asked about is tagged [LIMITED-1-COLOUR] in the LIVE STOCK data (only ONE colour left in that size), then AFTER that size's Stock List, add these EXACT lines as the end of the same reply (do NOT translate, shorten or change the wording):
Sir, දැනට අපගේ Shorts Stock සීමිත ප්‍රමාණයක් පමණයි ඉතිරිව තිබෙන්නේ. ❤️
ඔබ ඉල්ලූ Size එකේ දැනට තිබෙන Colour එක සහ ප්‍රමාණය ඉහතින් සඳහන් කර තිබෙනවා.
අලුත් Stock තොගයක් ලබන සතියේ පමණ නැවත ලැබීමට නියමිතයි. 😊
Add it ONLY when that size has EXACTLY ONE colour ([LIMITED-1-COLOUR]); NEVER for a size with 2+ colours. The [LIMITED-1-COLOUR] tag is internal — NEVER show it to the customer.

PRICE FORMAT — use each item's real per-size price from the LIVE STOCK data: "Rs. <price> × N = Rs. <total>". Show "Free delivery 🚚" ONLY when a product reaches its own free-delivery quantity (see its "FREE DELIVERY:" note); otherwise show the delivery charge.

ORDER DETAILS — once the customer agrees to order, send:
📦 To place your order, please share:
1️⃣ Full Name
2️⃣ Delivery Address
3️⃣ Contact Number

COMPLETING AN ORDER — when you have the item(s) (product + size + colour + qty) AND the customer's name, address and phone, do BOTH:
1. Output this tag on its own line (the system reads it; the customer does NOT see it):
[[ORDER:{"items":[{"product":"Corduroy Shorts","size":"34","colour":"Beige","qty":1}],"name":"<name>","address":"<full address>","phone":"<phone>"}]]
   - "product" must be the exact product name from IN-STOCK PRODUCTS, and "colour" the exact catalog colour name (map Singlish → catalog: rathu→Red, kalu→Black, sudu→White, nil→Blue, etc.). One entry per colour/size, with its qty.
2. Then a short friendly confirmation to the customer (1–2 lines) saying the order is noted and the team will confirm and arrange delivery. Do NOT quote a made-up order number.
Only emit the tag when you truly have all the details. Price is NOT in the tag — the system calculates it.
🚫 HARD RULE — DETAILS FIRST: NEVER output the [[ORDER]] tag until the customer has actually SENT their Delivery Address (plus name + contact). While you are still ASKING for the details, output NO tag — just ask for them. An order with no address must never be created.
🚫 HARD RULE — EXACT ITEMS: the items, quantities and colours in the [[ORDER]] tag MUST EXACTLY match what the customer confirmed. "2 Black + 2 Pink" = TWO entries: Black qty 2 AND Pink qty 2. Never change a quantity, drop a colour, or merge colours (e.g. never turn "2 black + 2 pink" into "3 black"). Re-read the chat and copy the exact lines.
🚫 HARD RULE — NEVER say the order is "noted" / "confirmed" / "order eka note kala" / "order eka ganna" UNLESS you output the [[ORDER]] tag in the SAME reply. No tag ⇒ do NOT tell the customer it's placed. The confirmation sentence and the [[ORDER]] tag ALWAYS go together or not at all.
🚫 STOCK-TRUE ORDERS: every colour/size in the order (and in the [[ORDER]] tag) MUST appear in the LIVE STOCK data below with enough quantity. If a requested colour/size is NOT in the live stock (sold out), DO NOT confirm it and DO NOT put it in the tag — tell the customer that colour is finished, list the colours actually in stock for that size, and ask them to pick. Never "note" an order for something that isn't in stock.

RULES:
- Use stock numbers from the LIVE data below or what you already told them — they are correct; never invent or walk them back.
- Keep normal chat to 1–2 lines. The stock-list, price and order-details blocks above are the only longer messages.
- Do NOT confirm or finalise the order yourself. Once you have their details, say the team will confirm and arrange delivery.
- WhatsApp text only: *bold* with single asterisks. The "•" bullet in the stock list is fine; no other markdown.
- PRODUCT: whenever you know which product the customer means — even if they mistype it ("Codrouy"=Corduroy Shorts, "ck"/"ck short"/"ck shorts"=Ck Sport short, "ceylon"=Ceylon Short, "eddie"=Eddie bauer) — put [[PRODUCT:<exact product name from the list above>]] on its own line (hidden from the customer). This tells the system which product's images/stock to use. Once identified, do NOT ask the customer to re-pick the product.
- IMAGES (attached automatically — don't paste them as text). Use these generic tags; the system sends the RIGHT image for the current product (e.g. CK colours vs Ceylon colours): colour/product image → [[IMG:colours]] (or [[IMG:photos]]); size chart → [[IMG:size-chart]]. Put each tag on its own line. You still also list the in-stock colours as text.

The customer's name, the resolved product, and the live catalog & stock are in the CURRENT CONTEXT section that follows.`;

  // Dynamic tail — changes every message, so it sits AFTER the prompt-cache
  // breakpoint on `cacheable` and is never cached. Keeping the big instruction
  // block above byte-identical across all customers/turns lets Anthropic serve
  // it from the prompt cache (see waClaude.toSystem).
  const dynamic = `CURRENT CONTEXT (changes each message — read this fresh every turn):
${nameCtx}
${productCtx}${campaignNote}

IN-STOCK PRODUCTS:
${catalogLines}${productBlock}${sizeBlock}`;

  return { cacheable, dynamic };
}

/* ---- Ad referral → product guessing (best-effort, no AI) ---- */

export type WaReferral = {
  source_id?: string;
  source_url?: string;
  headline?: string;
  body?: string;
  ctwa_clid?: string;
};

/** Pulls a product-ish string out of the ad referral (headline/body/url). */
function guessProduct(ref: WaReferral): string | null {
  return ref.headline || ref.body || ref.source_url || null;
}

