/*
 * Pure WhatsApp-bot helpers — NO database, NO path aliases — so they can be
 * unit-tested directly by the node:test runner (which doesn't resolve "@/…").
 * The DB queries live in waStock.ts and import from here.
 */

export type ProductStock = {
  product: string;
  category: string;
  colors: { name: string; qty: number }[];
};

/*
 * The catalog stores size names inconsistently — e.g. both "M" and "Medium",
 * both "3XL" and "XXXL" exist as separate Size rows. So we expand whatever the
 * customer typed into every equivalent spelling and match case-insensitively,
 * otherwise "Large" would silently miss the "L" stock (and vice-versa).
 */
const SIZE_ALIASES: Record<string, string[]> = {
  xs: ["xs", "extra small"],
  s: ["s", "small"],
  m: ["m", "medium"],
  l: ["l", "large"],
  xl: ["xl", "extra large"],
  xxl: ["xxl", "2xl"],
  xxxl: ["xxxl", "3xl"],
};

// Reverse index: EVERY spelling (incl. "large", "2xl", …) → its canonical key,
// so expansion works no matter which variant the customer types.
const ALIAS_TO_KEY: Record<string, string> = {};
for (const [key, variants] of Object.entries(SIZE_ALIASES)) {
  for (const v of variants) ALIAS_TO_KEY[v] = key;
}

export function expandSizeAliases(input: string): string[] {
  const typed = input.trim().toLowerCase();
  if (!typed) return [];
  const canonical = ALIAS_TO_KEY[typed] ?? typed;
  const group = SIZE_ALIASES[canonical];
  return group ? group : [typed]; // numeric sizes ("32") fall through as-is
}

/**
 * Returns the raw size token if the WHOLE message is just a size, else null.
 * Accepts "32", "  34 ", "L", "xl", "3XL", "Large" — not "size 32 please".
 * Alias normalisation (Large→L, 3XL→XXXL, …) happens in getStockBySize.
 */
export function parseSize(body: string): string | null {
  const t = body.trim();
  if (/^\d{2}$/.test(t)) return t; // 28–44 waist sizes
  if (/^(xs|s|m|l|xl|xxl|xxxl|2xl|3xl|small|medium|large|extra\s*large)$/i.test(t)) {
    return t;
  }
  return null;
}

/*
 * Image sending: the AI can embed a tag like [[IMG:size-chart]] in its reply to
 * ask the bot to attach an image. Only keys in WA_IMAGE_PATHS are honoured
 * (public files under essencefit.lk/wa/); unknown tags are simply stripped.
 */
export const WA_IMAGE_PATHS: Record<string, string> = {
  // Corduroy Shorts — the two labeled colour-grid images. NOTE: new filenames
  // (not corduroy-1/2.jpg) so WhatsApp can't serve a stale cached copy of the
  // old images at the same URL.
  "corduroy-1": "/wa/corduroy-colours-1.jpg",
  "corduroy-2": "/wa/corduroy-colours-2.jpg",
  "corduroy-size-chart": "/wa/corduroy-size-chart.jpg",
  // CK / Ceylon / Eddie Bauer shorts — colour images + a shared size chart
  "ck-colours": "/wa/ck-colours.jpg",
  "ceylon-colours": "/wa/ceylon-colours.jpg",
  "eddie-colours": "/wa/eddie-colours.jpg",
  "shorts-size-chart": "/wa/shorts-size-chart.jpg",
};

/*
 * Generic image "intents" the AI (or a keyword) can request; the agent maps
 * them to the RIGHT product's actual image via PRODUCT_MEDIA, so e.g. a colours
 * request on CK Sport short sends ck-colours, on Ceylon sends ceylon-colours.
 */
export type ImageIntent = "photos" | "size-chart" | "colours";
const INTENTS: ImageIntent[] = ["photos", "size-chart", "colours"];
export const isImageIntent = (s: string): s is ImageIntent => (INTENTS as string[]).includes(s);

// Per product: the colour/product image(s) and the size chart.
const PRODUCT_MEDIA: Record<string, { images: string[]; sizeChart?: string }> = {
  "corduroy shorts": { images: ["corduroy-1", "corduroy-2"], sizeChart: "corduroy-size-chart" },
  "ck sport short": { images: ["ck-colours"], sizeChart: "shorts-size-chart" },
  "ceylon short": { images: ["ceylon-colours"], sizeChart: "shorts-size-chart" },
  "eddie bauer": { images: ["eddie-colours"], sizeChart: "shorts-size-chart" },
};

/** Maps generic intents to the resolved product's real image keys. "photos" and
 *  "colours" both resolve to the product's colour/product image(s); "size-chart"
 *  to its chart. Returns only images that exist for that product. */
export function resolveProductImages(
  productName: string | null,
  intents: ImageIntent[]
): string[] {
  const media = productName ? PRODUCT_MEDIA[productName.trim().toLowerCase()] : undefined;
  if (!media) return [];
  const keys: string[] = [];
  for (const intent of intents) {
    if ((intent === "photos" || intent === "colours")) keys.push(...media.images);
    if (intent === "size-chart" && media.sizeChart) keys.push(media.sizeChart);
  }
  return [...new Set(keys)].filter((k) => WA_IMAGE_PATHS[k]);
}

/**
 * Deterministic image-request detection from the customer's message, so a chart
 * / colours request sends the image even if the AI doesn't emit the tag.
 * Conservative keyword match (English + common Singlish).
 */
export function detectImageRequest(text: string): ImageIntent[] {
  const t = text.toLowerCase();
  const out: ImageIntent[] = [];
  // Size chart — "chart" is specific; or "size chart/eka" + a send cue. NOT a
  // bare "size eka 34" (that's the customer stating their size, not asking).
  if (
    /size\s*chart|sizechart|\bchart\b/.test(t) ||
    /size\s*(chart|eka)\s*(ewanna|penna|pennanna|one|denna)/.test(t)
  ) {
    out.push("size-chart");
  }
  // Colours — asking to SEE the colours, not just naming a colour while ordering
  // ("black colour ekak" must NOT trigger a re-send).
  if (
    /colou?rs?\s*(chart|list|tika|eka)?\s*(ewanna|penna|pennanna|balanna|monawa|mona|mokak|thiyen|one|denna)/.test(t) ||
    /\b(colou?r|pata)\s*(chart|list)\b/.test(t) ||
    /^\s*colou?rs?\s*\??\s*$/.test(t) ||
    /pata\s*tika\s*(ewanna|penna)/.test(t)
  ) {
    out.push("colours");
  }
  // Photos — an explicit photo/pic/image ask, or "penna/balanna" (show me).
  if (/\b(photo|photos|pic|pics|image|images)\b/.test(t) || /\b(penna|pennanna|balanna)\b/.test(t)) {
    out.push("photos");
  }
  return out;
}

/**
 * Conservative detector for a customer explicitly needing a HUMAN — an agent
 * request, or a complaint / return / refund / wrong-item. Kept tight to avoid
 * pausing normal sales chat; the AI's [[HANDOFF:support]] tag catches subtler
 * phrasings, and this runs even when the AI is unavailable (2a fallback).
 */
export function detectHumanRequest(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\b(agent|human|manager|operator|complaint|refund)\b/.test(t) ||
    /\bcall\s*(karanna|ekak|eka)\b/.test(t) ||
    /\bkenek\s*(ekka|ta)?\s*(katha|kiyala|kiyanna|connect|one)\b/.test(t) ||
    /\bprashna(yak|ya)\b/.test(t) ||
    /\b(maru|return|exchange)\s*karann?a\b/.test(t) ||
    /\b(waradi|wrong)\s*(item|ekak|eka)\b/.test(t)
  );
}

/**
 * Detects customization / custom-print / DTF intent (the bot never quotes these
 * prices — it gathers the design and the owner quotes). Used for an early
 * "heads-up" owner alert the moment customization comes up. Broad but anchored
 * on customization words so normal shorts chat doesn't trip it.
 */
export function detectCustomizationIntent(text: string): boolean {
  const t = text.toLowerCase();
  if (/\b(customi[sz]e|customi[sz]ing|personali[sz]e|dtf)\b/.test(t)) return true;
  if (/\bcustom\s*(print|design|order|t-?shirt|tshirt)\b/.test(t)) return true;
  if (/\blogo\b/.test(t)) return true;
  // "print" used as a service, not a product word
  if (/\bprint\b/.test(t) && /(karan|gahan|ekata|charge|denaw)/.test(t)) return true;
  // a design/photo/name + an apply verb
  if (
    /\b(design|photo|poto|akuru|nama)\b/.test(t) &&
    /(gahan|print|danna|ewann|hadan)/.test(t)
  ) {
    return true;
  }
  return false;
}

/**
 * Detects a WHOLESALE / bulk / resale inquiry. The bot does NOT quote wholesale
 * prices (those are given by a human), so this hands off: pause + owner Telegram
 * alert. Anchored on strong wholesale signals so normal retail haggling ("adu
 * karanna puluwanda?" for one item) does NOT trip it — that stays retail.
 */
export function detectWholesaleIntent(text: string): boolean {
  const t = text.toLowerCase();
  // Strong wholesale words (English + Singlish + common misspellings) + Sinhala "තොග".
  if (/\b(wholesale|whole\s*sale|holesale|holl?\s*sale|hol\s*sale)\b/.test(t)) return true;
  if (/\bthoga\b|\btoga\b|තොග/.test(text)) return true; // "thoga" = wholesale/bulk
  if (/\bbulk\b/.test(t)) return true;
  if (/\b(resale|re-?sale)\b/.test(t)) return true;
  if (/(naw?atha|aye|apahu)\s*wikun/.test(t)) return true; // resell: "naawatha/ayeth wikunanna"
  if (/(shop|kade|kadey|kadee|kada)\s*ek(ak)?(ata|ta)?\s*(ganna|wikun|dann)/.test(t)) return true;
  if (/minimum\s*order/.test(t)) return true;
  if (/price\s*list/.test(t)) return true;
  if (/retail\s*(nemei|newei|nowei|nattan|neme)/.test(t)) return true; // "retail nemei wholesale one"
  // Bulk quantity + "if I take…" + a price/discount word, in any order:
  // "10k gaththoth adu karanawada", "10k wage gaththoth adu", "50k gaththoth discount".
  if (
    /\b\d{2,}\s*k?\b/.test(t) &&
    /ga[th]{2,5}(oth?|a)/.test(t) && // gaththoth / gattoth / gaththa / aragaththoth
    /(adu|discount|wholesale|price|aduwak|gana)/.test(t)
  ) {
    return true;
  }
  if (/\b\d{2,}\s*(pieces?|pcs)\b/.test(t)) return true; // "20 pieces" implies bulk
  return false;
}

/**
 * Detects a DELIVERY-TIME / order-arrival / dispatch / "where's my parcel"
 * inquiry. The bot can't read Fardar's live tracking, so this is used as the
 * deterministic FALLBACK (AI down): send the Fardar reply + alert the owner on
 * Telegram to check and follow up — WITHOUT pausing. Anchored on a "when / how
 * long" question paired with a receive/arrive word (so normal availability chat
 * like "thiyenawada?" does NOT trip it).
 */
export function detectDeliveryInquiry(text: string): boolean {
  const t = text.toLowerCase();

  // Dispatch / tracking are always about a shipment's status.
  if (/\bdispatch(ed|ing)?\b/.test(t)) return true;
  if (/\btracking\b|\btrack\s*(karann?a|eka|number|no)\b/.test(t)) return true;

  // "where is my parcel/order?" — English + Singlish "koheda" + a shipment noun.
  if (/\b(where'?s|where\s+is)\b[^?]*\b(parcel|package|order|delivery)\b/.test(t)) return true;
  if (/\bkoheda\b/.test(t) && /\b(parcel|package|order|delivery)\b/.test(t)) return true;

  // Urgency / "this week" asks.
  if (/\bikmana(ta|in)\b|\burgent(ly)?\b/.test(t)) return true;
  if (/\b(me|mee)\s*sathiye\b/.test(t) && /(labag|labe|enaw|enne|puluwan)/.test(t)) return true;

  // A "when / how long / how many days" question paired with a receive/arrive word.
  const timeQ =
    /\bkawada(da)?\b|\bkeeyak(in)?\b|\bkochchara\s*kal\b|\bhow\s+(long|many\s+days)\b|\bwhen\b/.test(t);
  const recvCtx =
    /\b(deliver(y|ed|s)?|parcel|package|order|courier|labenne|labaganna|labe|enne|arrive[sd]?)\b/.test(t) ||
    /\benaw/.test(t); // enawa / enawada ("will it come?")
  if (timeQ && recvCtx) return true;

  // "dawas keeyak / dawas kochchara" — how many days (to arrive).
  if (/\bdawas\b/.test(t) && /(keeyak|kochchara|wela|yan|gan)/.test(t)) return true;

  return false;
}

/**
 * Detects a DELIVERY-BRANCH inquiry — "which Fardar branch does my parcel go
 * to / nearest branch / branch contact number / delivery center". Handled
 * deterministically (the AI doesn't know the branch list): the bot answers the
 * nearest branch from the customer's address, or asks for their area.
 */
export function detectBranchInquiry(text: string): boolean {
  const t = text.toLowerCase();
  if (/\bbranch\b/.test(t)) return true; // every "branch" phrasing
  if (/ශාඛාව|ශාකාව|ශාඛාවේ/.test(text)) return true; // Sinhala "branch"
  if (/delivery\s*(center|centre|branch)/.test(t)) return true;
  if (/fardar\s*(office|branch|center|centre|ekak?)/.test(t)) return true;
  // "koheda/koheta parcel/order eka yanne" — which place does it go to
  if (/\bkohe(da|ta|dha|the?)\b/.test(t) && /\b(parcel|order)\b/.test(t) && /\byann?e\b/.test(t)) return true;
  // "ape area ekata delivery karanne koheda idan da" — where from do you deliver
  if (/delivery\s*karann?e/.test(t) && /\bkohe(da|ta|dha|the?)\b/.test(t)) return true;
  return false;
}

export type BotOrderDraft = {
  items: { product: string; size: string; colour: string; qty: number }[];
  name?: string;
  address?: string;
  phone?: string;
};

/**
 * Extracts a completed-order payload the AI emits once it has all details:
 *   [[ORDER:{"items":[{"product":"Corduroy Shorts","size":"34","colour":"Beige","qty":1}],
 *            "name":"...","address":"...","phone":"..."}]]
 * Returns the cleaned text (tag removed) and the parsed draft (or null).
 */
export function parseOrderTag(reply: string): { text: string; order: BotOrderDraft | null } {
  const m = reply.match(/\[\[ORDER:\s*(\{[\s\S]*?\})\s*\]\]/i);
  const text = reply.replace(/\[\[ORDER:[\s\S]*?\]\]/i, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!m) return { text, order: null };
  try {
    const raw = JSON.parse(m[1]) as BotOrderDraft;
    if (!Array.isArray(raw.items) || raw.items.length === 0) return { text, order: null };
    const items = raw.items
      .filter((i) => i && i.product && i.size && i.colour)
      .map((i) => ({
        product: String(i.product),
        size: String(i.size),
        colour: String(i.colour),
        qty: Math.max(1, Math.floor(Number(i.qty) || 1)),
      }));
    if (items.length === 0) return { text, order: null };
    return {
      text,
      order: {
        items,
        name: raw.name ? String(raw.name) : undefined,
        address: raw.address ? String(raw.address) : undefined,
        phone: raw.phone ? String(raw.phone) : undefined,
      },
    };
  } catch {
    return { text, order: null };
  }
}

/**
 * Extracts a [[HANDOFF:<reason>]] tag the AI emits when a conversation should go
 * to a human (e.g. customization/print pricing, which the bot must never quote).
 * Returns the cleaned text (tag removed) and the reason string (or null).
 */
export function parseHandoffTag(reply: string): { text: string; handoff: string | null } {
  const m = reply.match(/\[\[HANDOFF:\s*([^\]]*?)\s*\]\]/i);
  const text = reply.replace(/\[\[HANDOFF:[^\]]*\]\]/gi, "").replace(/\n{3,}/g, "\n\n").trim();
  return { text, handoff: m ? (m[1].trim() || "handoff") : null };
}

/**
 * Extracts a [[PRODUCT:<name>]] tag the AI emits once it has identified which
 * product the customer means (it handles typos like "Codrouy"). Returns the
 * cleaned text and the raw product name (caller validates against the catalog).
 */
export function parseProductTag(reply: string): { text: string; product: string | null } {
  const m = reply.match(/\[\[PRODUCT:\s*([^\]]+?)\s*\]\]/i);
  const text = reply.replace(/\[\[PRODUCT:[^\]]*\]\]/gi, "").replace(/\n{3,}/g, "\n\n").trim();
  return { text, product: m ? m[1].trim() : null };
}

/** Splits an AI reply into clean text + the image keys it asked to attach. */
export function parseImageTags(reply: string): { text: string; imageKeys: string[] } {
  const keys: string[] = [];
  const text = reply
    .replace(/\[\[IMG:([a-z0-9-]+)\]\]/gi, (_m, k: string) => {
      const key = k.toLowerCase();
      // Keep generic intents (colours/photos/size-chart) and direct real keys;
      // drop true garbage. The agent maps intents to the product's real images.
      if (WA_IMAGE_PATHS[key] || isImageIntent(key)) keys.push(key);
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, imageKeys: [...new Set(keys)] };
}

/**
 * Looser size extraction that also catches a size stated mid-sentence with a
 * cue word: "ina 36" / "size 36" / "36 size" / "waist 36" ("ina" = waist in
 * Singlish), plus a bare "36". Returns the numeric size or null.
 */
export function extractSize(text: string): string | null {
  const t = text.trim();
  const NUM = "(2[89]|3\\d|4[0-4])"; // waist sizes 28–44
  // cue word before the number: ina/size/waist/weist 40
  let m = t.match(new RegExp(`\\b(?:ina|inna|size|waist|weist)\\s*${NUM}\\b`, "i"));
  if (m) return m[1];
  // number before a cue word: 40 size / 40 ina
  m = t.match(new RegExp(`\\b${NUM}\\s*(?:size|ina|inna)\\b`, "i"));
  if (m) return m[1];
  // "<size> thiyada / thiyenawada / tynwda / one / nadda" — asking about a size
  m = t.match(
    new RegExp(`\\b${NUM}\\s*(?:thiya\\w*|thiye\\w*|tiyen\\w*|tynw\\w*|avail\\w*|one|nadda)\\b`, "i")
  );
  if (m) return m[1];
  // whole message is just a size
  const p = parseSize(t);
  if (p && /^\d{2}$/.test(p)) return p;
  return null;
}

/*
 * Customer colour word → the exact catalog colour name. Lets the bot check, in
 * CODE (not via the AI), whether the colours a customer names are in stock.
 * Longest aliases are matched first so "navy blue"/"dark brown" beat "blue"/"brown".
 */
const COLOUR_ALIASES: Record<string, string> = {
  "dark brown": "Dark Brown", "navy blue": "Navy", "dhum pata": "Ash",
  black: "Black", kalu: "Black", kalupata: "Black", balck: "Black", blck: "Black",
  navy: "Navy", nil: "Navy", nila: "Navy", blue: "Navy", navi: "Navy",
  ash: "Ash", grey: "Ash", gray: "Ash", dhum: "Ash", ashe: "Ash",
  gold: "Gold", gld: "Gold",
  maroon: "Maroon", marron: "Maroon", maroom: "Maroon", maron: "Maroon",
  beige: "Beige", beigh: "Beige", beije: "Beige",
  // plain "brown" → "Brown" (NOT "Dark Brown"): a customer saying "brown" means
  // the plain colour by default. "dark brown" is a longer alias matched first, so
  // it still resolves to "Dark Brown". Forcing "brown" → "Dark Brown" made the bot
  // echo "Dark Brown" when the customer said "brown" and check the wrong colour.
  brown: "Brown", brawn: "Brown", brwn: "Brown",
  white: "White", sudu: "White", suddha: "White",
  red: "Red", rathu: "Red", raththu: "Red",
  green: "Green", kola: "Green",
  cream: "Cream",
  yellow: "Yellow", kaha: "Yellow",
  pink: "Pink", rosa: "Pink",
  orange: "Orange", thambili: "Orange",
};

/** Extracts the catalog colour names a customer named in a message (de-duped,
 *  in the order mentioned). DB-free so it's unit-testable. */
export function detectColours(text: string): string[] {
  // Longest aliases first so "navy blue"/"dark brown" win over "blue"/"brown".
  // Matched spans are blanked (same length → indices preserved) so a sub-alias
  // isn't double-counted. Result is ordered by where each colour first appears.
  let scan = " " + text.toLowerCase().replace(/[,/|]/g, " ") + " ";
  const keys = Object.keys(COLOUR_ALIASES).sort((a, b) => b.length - a.length);
  const firstIdx = new Map<string, number>();
  for (const k of keys) {
    const re = new RegExp(`\\b${k.replace(/\s+/g, "\\s+")}\\b`);
    const m = re.exec(scan);
    if (m) {
      const cat = COLOUR_ALIASES[k];
      if (!firstIdx.has(cat)) firstIdx.set(cat, m.index);
      scan = scan.replace(new RegExp(re.source, "g"), (s) => " ".repeat(s.length));
    }
  }
  return [...firstIdx.entries()].sort((a, b) => a[1] - b[1]).map((e) => e[0]);
}

export type ColourReq = { colour: string; qty: number };

// "don't want this colour" words — so "maroon epa" / "maroon nathuwa" excludes it.
const COLOUR_NEG = "(epa|nathuwa|nathiwa|naha|nemei|nemeyi|wenna|cancel)";

/** Like detectColours but also pulls the per-colour quantity ("black 2k", "navy
 *  x3"), honours a global "okkoma 2" / "all 2", and DROPS negated colours
 *  ("maroon epa"). Two-digit numbers (28–44) next to a colour are treated as a
 *  size, not a quantity. Qty defaults to 1. DB-free / unit-testable. */
export function detectColourOrder(text: string): ColourReq[] {
  const raw = " " + text.toLowerCase().replace(/[,/|]/g, " ") + " ";
  const found = detectColours(text);
  if (!found.length) return [];
  // global quantity: "okkoma 2" / "all 2" / "hamekama 2"
  const gm = raw.match(/\b(okkoma|all|ha?mekama|hæmekama)\s*(\d)(?!\d)/);
  const globalQty = gm ? Math.max(1, parseInt(gm[2], 10)) : null;

  const result: ColourReq[] = [];
  for (const cat of found) {
    const aliases = Object.keys(COLOUR_ALIASES)
      .filter((k) => COLOUR_ALIASES[k] === cat)
      .map((a) => a.replace(/\s+/g, "\\s+"));
    let negated = false;
    let qty = globalQty ?? 1;
    for (const a of aliases) {
      // Singlish puts the negation AFTER the colour: "maroon epa" = don't want maroon.
      if (new RegExp(`\\b${a}\\b[^a-z0-9]{0,6}${COLOUR_NEG}`).test(raw)) {
        negated = true;
      }
      if (globalQty == null) {
        // single-digit qty right after the colour ("black 2", "black x2",
        // "black 2k/2i/2pcs"); a 2-digit 28–44 is a size → ignored by (\d)(?!\d).
        const qm = raw.match(new RegExp(`\\b${a}\\b\\s*x?\\s*(\\d)(?!\\d)\\s*(k|i|pcs|pc)?`));
        if (qm) qty = Math.max(1, parseInt(qm[1], 10));
      }
    }
    if (!negated) result.push({ colour: cat, qty });
  }
  return result;
}

/** Distinct garment sizes (28–44) explicitly present in the text. Used to bail
 *  out of the single-size colour check when the customer mixes sizes. */
export function sizesMentioned(text: string): string[] {
  const set = new Set<string>();
  const re = /\b(2[89]|3\d|4[0-4])\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(" " + text + " "))) set.add(m[1]);
  return [...set];
}

/*
 * ─── Product matching ──────────────────────────────────────────────────────
 * Resolve the customer's words to a catalog product name. Kept DB-free (takes
 * the catalog as a plain {product} list) so the colour-hijack / product-switch
 * class of bug is unit-testable. The agent calls this with the live catalog.
 */

// Generic garment words that don't identify a specific product on their own.
const GENERIC_WORDS = new Set([
  "short", "shorts", "tshirt", "t-shirt", "shirt", "tee", "polo", "collar",
  "dryfit", "dry", "fit", "sport", "active", "wear", "plain", "regular",
  "sleeveless", "skinner", "premium", "size", "color", "colour",
]);

// Colour words that appear INSIDE product names (e.g. "Regular Black Polo
// Collar T-Shirt"). These must NOT be treated as distinctive product
// identifiers — otherwise a customer picking the COLOUR "Black" / "Navy" would
// be matched to the colour-named product and silently switch products mid-order
// (the reported "all colours iwarai" bug: the colour check then ran against the
// wrong product's stock and found nothing).
const COLOUR_WORDS = new Set([
  "black", "white", "navy", "blue", "red", "green", "grey", "gray", "maroon",
  "gold", "ash", "beige", "brown", "pink", "yellow", "orange", "cream", "olive",
  "purple", "lavender", "sky", "peacock", "dark", "light", "highlight", "dot",
]);

// Common short names customers use → exact catalog product name. Checked first
// (longest phrase first) so "ck short"/"ck shorts"/"ck" all map to Ck Sport short.
const PRODUCT_ALIASES: [string, string][] = [
  ["ck sport shorts", "Ck Sport short"],
  ["ck sport short", "Ck Sport short"],
  ["ck shorts", "Ck Sport short"],
  ["ck short", "Ck Sport short"],
  ["ck", "Ck Sport short"],
  ["corduroy shorts", "Corduroy Shorts"],
  ["corduroy short", "Corduroy Shorts"],
  ["corduroy", "Corduroy Shorts"],
  ["ceylon shorts", "Ceylon Short"],
  ["ceylon short", "Ceylon Short"],
  ["ceylon", "Ceylon Short"],
  ["eddie bauer", "Eddie bauer"],
  ["eddie", "Eddie bauer"],
];

/**
 * Matches text against catalog product names. Order: explicit aliases ("ck
 * short" → Ck Sport short) → full-name substring → distinctive word. Generic
 * garment words and colour words never match alone. Only returns products that
 * are in the supplied (in-stock) catalog. Takes a plain {product} list so it
 * stays DB-free and unit-testable.
 */
export function matchCatalog(text: string, catalog: { product: string }[]): string | null {
  const hay = text.toLowerCase();
  const inStock = (name: string) =>
    catalog.some((c) => c.product.toLowerCase() === name.toLowerCase());
  // Aliases first.
  for (const [alias, product] of PRODUCT_ALIASES) {
    if (new RegExp(`\\b${alias}\\b`).test(hay) && inStock(product)) return product;
  }
  // Longest product name first, so "Ck Sport short" beats a bare "short".
  const byLen = [...catalog].sort((a, b) => b.product.length - a.product.length);
  for (const c of byLen) {
    if (hay.includes(c.product.toLowerCase())) return c.product;
  }
  // Distinctive-word fallback (e.g. "corduroy", "ceylon", "eddie").
  for (const c of byLen) {
    const tokens = c.product
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !GENERIC_WORDS.has(w) && !COLOUR_WORDS.has(w));
    if (tokens.some((tok) => new RegExp(`\\b${tok}\\b`).test(hay))) return c.product;
  }
  return null;
}

/** Formats the live stock for a size into the WhatsApp reply text. */
export function formatStockReply(size: string, stock: ProductStock[]): string {
  if (stock.length === 0) {
    return (
      `Size ${size} දැනට stock නෑ 😔\n` +
      `ලඟදිම restock වෙයි — වෙන size එකක් try කරන්නත් පුළුවන් (30 / 32 / 34 / 36).`
    );
  }

  const lines: string[] = [`Size ${size} — available colours 👇\n`];
  for (const p of stock) {
    lines.push(`*${p.product}*`);
    for (const c of p.colors) {
      // ⚡ marks low stock (≤5) — a gentle scarcity nudge.
      lines.push(`  • ${c.name} — ${c.qty}${c.qty <= 5 ? " ⚡" : ""}`);
    }
    lines.push("");
  }
  lines.push("ඕන colour එක reply කරන්න, order එක හදලා දෙන්නම් 🙌");
  return lines.join("\n");
}

/** One line of a collected order that can't be filled. */
export type ShortLine = { product: string; size: string; colour: string };

/*
 * Customer reply when a bot-collected order has line(s) we CAN'T fill (sold out,
 * or a colour/size that doesn't exist). The bot must never "confirm" these — this
 * deterministic message replaces the AI's reply so a customer is told the truth
 * and offered the colours actually in stock. `altBySize` maps each affected size
 * to a comma-separated list of in-stock colours for that product (empty if none).
 */
export function formatOrderShortageReply(
  short: ShortLine[],
  altBySize: Record<string, string>
): string {
  const lines: string[] = ["Aney sorry 🙏 meka දැනට out of stock:\n"];
  for (const l of short) lines.push(`  • ${l.product} — ${l.size} / ${l.colour}`);
  for (const sz of [...new Set(short.map((l) => l.size))]) {
    const alt = altBySize[sz];
    lines.push(alt ? `\nSize ${sz} තියෙන colours: ${alt}` : `\nSize ${sz} දැනට stock නෑ 😔`);
  }
  lines.push("\nවෙන colour එකක් කියන්න, order එක update කරලා දෙන්නම් 🙌");
  return lines.join("\n");
}
