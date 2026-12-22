/*
 * WhatsApp-bot evaluation corpus — a frozen set of real-world customer messages
 * labelled with the EXPECTED deterministic parse. This is the regression net for
 * the comprehension bugs that keep recurring (colour-word product hijack,
 * "1 කියද" misread as a size, wholesale vs retail haggling, stale/mixed sizes).
 *
 * Each case only asserts the fields it declares — leave a field undefined and
 * the runner skips that function for that case. Add a new real message here with
 * the outcome you want and it becomes a permanent guardrail.
 *
 * The runner lives in wa-eval.test.ts. Run: npm run test:unit
 */
import type { ColourReq } from "../../src/lib/waReply.ts";
import type { ImageIntent } from "../../src/lib/waReply.ts";

/** A catalog that mirrors the live in-stock products PLUS a colour-named decoy
 *  ("Regular Black Polo Collar T-Shirt") so the colour-word hijack can be
 *  caught: saying the COLOUR "Black" must not switch the product to the decoy. */
export const TEST_CATALOG: { product: string }[] = [
  { product: "Corduroy Shorts" },
  { product: "Ck Sport short" },
  { product: "Ceylon Short" },
  { product: "Eddie bauer" },
  { product: "Regular Black Polo Collar T-Shirt" },
];

export type EvalCase = {
  /** The raw customer message. */
  msg: string;
  /** Why this case exists / which bug class it guards (shown on failure). */
  note?: string;
  // ── expectations (only the declared ones are asserted) ──
  /** extractSize(msg) — the garment size the customer stated, or null. */
  size?: string | null;
  /** matchCatalog(msg, TEST_CATALOG) — resolved product name, or null. */
  product?: string | null;
  /** detectColours(msg) — catalog colour names, in order mentioned. */
  colours?: string[];
  /** detectColourOrder(msg) — per-colour qty, negations dropped. */
  colourOrder?: ColourReq[];
  /** sizesMentioned(msg) — distinct 28–44 sizes present. */
  sizes?: string[];
  /** detectImageRequest(msg) — image intents the customer asked to SEE. */
  image?: ImageIntent[];
  /** detectWholesaleIntent(msg) */
  wholesale?: boolean;
  /** detectHumanRequest(msg) */
  human?: boolean;
  /** detectCustomizationIntent(msg) */
  custom?: boolean;
  /** detectDeliveryInquiry(msg) */
  delivery?: boolean;
};

export const CORPUS: EvalCase[] = [
  // ─────────────────────────────────────────────────────────────────────────
  // Colour-word product hijack (v0.11.0, memory wa-colour-word-product-hijack)
  // Stating a COLOUR must never switch the product to a colour-named garment.
  // ─────────────────────────────────────────────────────────────────────────
  {
    msg: "black",
    note: "bare colour must NOT match the Black-named t-shirt product",
    product: null,
    colours: ["Black"],
  },
  {
    msg: "black colour ekak 34",
    note: "ordering black in a size must not hijack the product",
    product: null,
    colours: ["Black"],
    image: [],
  },
  {
    msg: "navy 2k black 1",
    note: "colour+qty while ordering; no product switch",
    product: null,
    colourOrder: [
      { colour: "Navy", qty: 2 },
      { colour: "Black", qty: 1 },
    ],
  },
  {
    msg: "corduroy black 34",
    note: "explicit product word wins; colour is just the colour",
    product: "Corduroy Shorts",
    colours: ["Black"],
  },

  // ─────────────────────────────────────────────────────────────────────────
  // "1 කියද" / bare number = price-for-N, never a size (v0.12.0, memory
  // wa-number-price-not-size). Sizes are 28–44 / S–3XL only.
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "1 kiyada", note: "'1 kiyada' = price for 1, not size 1", size: null },
  { msg: "2 kiyada", note: "price-for-two, not a size", size: null },
  { msg: "1", note: "lone 1 is never a size", size: null, sizes: [] },
  { msg: "3 ක් ගන්න", note: "quantity 3, not size 3", size: null },

  // ─────────────────────────────────────────────────────────────────────────
  // Size extraction incl. 38/40/44 and mid-sentence cues (v0.6/0.7/0.12).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "34", size: "34", sizes: ["34"] },
  { msg: "ina 36", note: "'ina' = waist", size: "36" },
  { msg: "40 thiyada", size: "40" },
  { msg: "38 thiyenawada?", size: "38" },
  { msg: "size 44", size: "44" },
  // KNOWN GAP: the deterministic extractor matches "size 32" but not
  // "size eka 32" (the "eka" between the cue and the number) — this phrasing is
  // left to the LLM layer. Documented here; flip to "32" if extractSize is
  // taught this pattern.
  { msg: "size eka 32", size: null, image: [] },
  { msg: "hi dear", size: null },

  // ─────────────────────────────────────────────────────────────────────────
  // Colour detection — Singlish, typos, multi-word colours (v0.10/0.11).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "kalu navy beige", colours: ["Black", "Navy", "Beige"] },
  { msg: "marron, ash, black", note: "typo maroon", colours: ["Maroon", "Ash", "Black"] },
  { msg: "navy blue ekak", note: "navy blue = Navy once, not Navy+Blue", colours: ["Navy"] },
  { msg: "dark brown one", note: "dark brown = Dark Brown once", colours: ["Dark Brown"] },
  { msg: "colours monawada?", note: "asking to see colours, not naming one", colours: [], image: ["colours"] },

  // ─────────────────────────────────────────────────────────────────────────
  // Colour order: qty parsing, "okkoma N", negation (v0.10.0).
  // ─────────────────────────────────────────────────────────────────────────
  {
    msg: "black 2 navy 1",
    colourOrder: [
      { colour: "Black", qty: 2 },
      { colour: "Navy", qty: 1 },
    ],
  },
  {
    msg: "black navy okkoma 2",
    note: "global qty applies to all",
    colourOrder: [
      { colour: "Black", qty: 2 },
      { colour: "Navy", qty: 2 },
    ],
  },
  {
    msg: "maroon epa black navy",
    note: "'maroon epa' drops maroon, keeps the rest",
    colourOrder: [
      { colour: "Black", qty: 1 },
      { colour: "Navy", qty: 1 },
    ],
  },
  {
    msg: "black 34",
    note: "a 2-digit 28–44 next to a colour is a SIZE not a qty",
    colourOrder: [{ colour: "Black", qty: 1 }],
    sizes: ["34"],
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Image request vs incidental colour/size (v0.6.0 detectImageRequest).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "size chart ewanna", image: ["size-chart"] },
  { msg: "chart", image: ["size-chart"] },
  { msg: "photo ekak ewanna", image: ["photos"] },
  { msg: "colours?", image: ["colours"] },
  { msg: "ck xl black 2", note: "ordering, not asking for an image", image: [] },

  // ─────────────────────────────────────────────────────────────────────────
  // Wholesale / bulk / resale → handoff (v0.13.0, memory wa-wholesale-handoff).
  // Retail single-item haggling stays retail.
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "wholesale thiyenawada?", wholesale: true },
  { msg: "shop ekakata ganna puluwanda?", wholesale: true },
  { msg: "10k gaththoth adu karanawada?", wholesale: true },
  { msg: "20 pieces walata price eka kiyada?", wholesale: true },
  { msg: "තොග වශයෙන් ගන්න මිල කීයද?", wholesale: true },
  { msg: "price list ekak thiyenawada?", wholesale: true },
  { msg: "adu karanna puluwanda?", note: "retail haggle, NOT wholesale", wholesale: false },
  { msg: "last price eka kiyada?", note: "retail haggle", wholesale: false },
  { msg: "ekak kiyada?", note: "single-item price", wholesale: false },

  // ─────────────────────────────────────────────────────────────────────────
  // Human handoff vs normal sales chat (v0.9.0 detectHumanRequest).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "I want to talk to an agent", human: true },
  { msg: "size eka maru karanna puluwanda", note: "exchange = human", human: true },
  { msg: "refund one", human: true },
  { msg: "30 thiyenawada?", human: false, wholesale: false },
  { msg: "hari gannam", note: "confirming an order, not a human request", human: false },

  // ─────────────────────────────────────────────────────────────────────────
  // Customization / print / DTF → gather-not-quote (v0.5.0).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "DTF print kiyada?", custom: true },
  { msg: "logo ekak gahanna puluwanda?", custom: true },
  { msg: "mage design eka print karanna", custom: true },
  { msg: "ceylon short kiyada?", note: "normal product price, not custom", custom: false },

  // ─────────────────────────────────────────────────────────────────────────
  // Delivery / dispatch / "where's my parcel" (v0.12.0 detectDeliveryInquiry).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "order eka kawada enne?", delivery: true },
  { msg: "dawas keeyakin enawada?", delivery: true },
  { msg: "parcel eka dan koheda thiyenne?", delivery: true },
  { msg: "where is my parcel?", delivery: true },
  { msg: "COD puluwanda?", note: "payment method, not delivery time", delivery: false },
  { msg: "32 thiyenawada?", note: "availability, not delivery", delivery: false },

  // ─────────────────────────────────────────────────────────────────────────
  // Product resolution — aliases & distinctive words (waAgent matchCatalog).
  // ─────────────────────────────────────────────────────────────────────────
  { msg: "ck short 34 thiyada", product: "Ck Sport short", size: "34" },
  { msg: "corduroy ekak one", product: "Corduroy Shorts" },
  { msg: "ceylon", product: "Ceylon Short" },
  { msg: "eddie bauer thiyenawada", product: "Eddie bauer" },
  { msg: "short ekak one", note: "generic garment word alone = no match", product: null },
];
