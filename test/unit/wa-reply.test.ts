// Unit tests for the WhatsApp bot's pure logic (no DB):
//   parseSize        — is the whole message just a size?
//   expandSizeAliases — map a typed size to all catalog spellings
//   formatStockReply  — turn stock rows into the customer-facing text
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseSize,
  expandSizeAliases,
  formatStockReply,
  parseImageTags,
  parseHandoffTag,
  detectHumanRequest,
  detectCustomizationIntent,
  detectWholesaleIntent,
  detectDeliveryInquiry,
  detectImageRequest,
  extractSize,
  formatOrderShortageReply,
  detectColours,
  detectColourOrder,
  sizesMentioned,
  type ProductStock,
  type ShortLine,
} from "../../src/lib/waReply.ts";

test("parseSize accepts bare numeric and letter sizes (any case / spacing)", () => {
  assert.equal(parseSize("32"), "32");
  assert.equal(parseSize("  34 "), "34");
  assert.equal(parseSize("L"), "L");
  assert.equal(parseSize("xl"), "xl");
  assert.equal(parseSize("3XL"), "3XL");
  assert.equal(parseSize("Large"), "Large");
});

test("parseSize rejects non-size messages", () => {
  assert.equal(parseSize("size 32 please"), null);
  assert.equal(parseSize("hi"), null);
  assert.equal(parseSize("black"), null);
  assert.equal(parseSize("320"), null); // 3 digits isn't a waist size
  assert.equal(parseSize(""), null);
});

test("expandSizeAliases merges the catalog's inconsistent spellings", () => {
  // Catalog stores both "L" and "Large" as separate Size rows — both must match.
  assert.deepEqual(expandSizeAliases("L"), ["l", "large"]);
  assert.deepEqual(expandSizeAliases("large"), ["l", "large"]);
  assert.deepEqual(expandSizeAliases("M"), ["m", "medium"]);
  assert.deepEqual(expandSizeAliases("3XL"), ["xxxl", "3xl"]);
  assert.deepEqual(expandSizeAliases("XXXL"), ["xxxl", "3xl"]);
  // Numeric sizes have no alias — pass through as-is.
  assert.deepEqual(expandSizeAliases("32"), ["32"]);
});

test("formatStockReply lists products, colours and quantities", () => {
  const stock: ProductStock[] = [
    {
      product: "Corduroy Shorts",
      category: "Shorts",
      colors: [
        { name: "Black", qty: 3 },
        { name: "Navy", qty: 1 },
      ],
    },
  ];
  const reply = formatStockReply("30", stock);
  assert.match(reply, /Size 30/);
  assert.match(reply, /\*Corduroy Shorts\*/); // bold product name
  assert.match(reply, /Black — 3/);
  assert.match(reply, /Navy — 1/);
  assert.match(reply, /reply කරන්න/); // call to action present
});

test("formatStockReply flags low stock (≤5) with ⚡ but not healthy stock", () => {
  const stock: ProductStock[] = [
    {
      product: "Corduroy Shorts",
      category: "Shorts",
      colors: [
        { name: "Ash", qty: 12 }, // healthy → no ⚡
        { name: "Black", qty: 3 }, // low → ⚡
        { name: "Navy", qty: 5 }, // exactly 5 → ⚡
      ],
    },
  ];
  const reply = formatStockReply("30", stock);
  assert.match(reply, /Ash — 12(?! ⚡)/); // healthy: no ⚡
  assert.match(reply, /Black — 3 ⚡/);
  assert.match(reply, /Navy — 5 ⚡/);
});

test("formatStockReply gives an out-of-stock message when nothing is available", () => {
  const reply = formatStockReply("32", []);
  assert.match(reply, /Size 32/);
  assert.match(reply, /stock නෑ/);
  assert.doesNotMatch(reply, /available colours/);
});

test("formatOrderShortageReply names sold-out lines and offers in-stock colours", () => {
  const short: ShortLine[] = [{ product: "Corduroy Shorts", size: "36", colour: "Gold" }];
  const reply = formatOrderShortageReply(short, { "36": "Navy, Ash, Beige, Maroon, Black" });
  assert.match(reply, /out of stock/);
  assert.match(reply, /Corduroy Shorts — 36 \/ Gold/);
  assert.match(reply, /Size 36 තියෙන colours: Navy, Ash, Beige, Maroon, Black/);
  assert.match(reply, /order එක update කරලා/); // call to action to pick another colour
});

test("formatOrderShortageReply says fully out when a size has no stock at all", () => {
  const short: ShortLine[] = [{ product: "Corduroy Shorts", size: "36", colour: "Gold" }];
  const reply = formatOrderShortageReply(short, { "36": "" });
  assert.match(reply, /Size 36 දැනට stock නෑ/);
});

test("parseImageTags extracts known image keys and strips the tags", () => {
  const r = parseImageTags("Here is the chart 👇\n[[IMG:size-chart]]\nAnd colours [[IMG:colours]]");
  assert.deepEqual(r.imageKeys, ["size-chart", "colours"]);
  assert.doesNotMatch(r.text, /\[\[IMG/); // tags removed from the text
  assert.match(r.text, /Here is the chart/);
});

test("parseImageTags ignores unknown tags and de-dupes", () => {
  const r = parseImageTags("[[IMG:size-chart]] a [[IMG:size-chart]] b [[IMG:unknown]]");
  assert.deepEqual(r.imageKeys, ["size-chart"]); // de-duped, unknown dropped
});

test("parseImageTags with no tags returns text unchanged and no images", () => {
  const r = parseImageTags("just a normal reply");
  assert.equal(r.text, "just a normal reply");
  assert.deepEqual(r.imageKeys, []);
});

test("parseHandoffTag extracts the reason and strips the tag", () => {
  const r = parseHandoffTag("Team member kenek price eka kiyai dear 🙏\n[[HANDOFF:customization]]");
  assert.equal(r.handoff, "customization");
  assert.doesNotMatch(r.text, /\[\[HANDOFF/);
  assert.match(r.text, /price eka kiyai/);
});

test("parseHandoffTag returns null when there's no tag, keeps text", () => {
  const r = parseHandoffTag("normal reply, no handoff");
  assert.equal(r.handoff, null);
  assert.equal(r.text, "normal reply, no handoff");
});

test("parseHandoffTag defaults a bare tag's reason to 'handoff'", () => {
  const r = parseHandoffTag("ok [[HANDOFF:]]");
  assert.equal(r.handoff, "handoff");
});

test("detectHumanRequest fires on explicit agent/complaint/return requests", () => {
  for (const s of [
    "I want to talk to an agent",
    "call karanna puluwanda?",
    "manager kenek ekka katha karanna",
    "mata prashnayak thiyenawa",
    "size eka maru karanna puluwanda",
    "waradi item ekak awa",
    "refund one",
  ]) {
    assert.equal(detectHumanRequest(s), true, `should fire: ${s}`);
  }
});

test("detectHumanRequest stays quiet on normal sales chat", () => {
  for (const s of [
    "30 thiyenawada?",
    "size chart ewanna",
    "black 2k one",
    "ceylon short kiyada?",
    "hari gannam",
    "colours monawada?",
  ]) {
    assert.equal(detectHumanRequest(s), false, `should NOT fire: ${s}`);
  }
});

test("detectCustomizationIntent fires on custom-print / DTF / logo talk", () => {
  for (const s of [
    "Customize karanna ona",
    "custom T-shirt hadanawada?",
    "DTF print kiyada?",
    "logo ekak gahanna puluwanda?",
    "print karanawada?",
    "mage design eka print karanna",
  ]) {
    assert.equal(detectCustomizationIntent(s), true, `should fire: ${s}`);
  }
});

test("detectCustomizationIntent stays quiet on normal shorts chat", () => {
  for (const s of [
    "30 thiyenawada?",
    "ceylon short kiyada?",
    "black 2k one",
    "size chart ewanna",
    "colours monawada?",
  ]) {
    assert.equal(detectCustomizationIntent(s), false, `should NOT fire: ${s}`);
  }
});

test("detectWholesaleIntent fires on wholesale / bulk / resale inquiries", () => {
  for (const s of [
    "Wholesale thiyenawada?",
    "Holl sale denawada?",
    "Wholesale ganna puluwanda?",
    "Bulk order ganna puluwanda?",
    "Resale karanna ganna puluwanda?",
    "Shop ekakata ganna puluwanda?",
    "10k wage gaththoth adu karanawada?",
    "20 pieces walata price eka kiyada?",
    "Wholesale price list ekak thiyenawada?",
    "Minimum order eka kiyada?",
    "50k gaththoth discount ekak denawada?",
    "Retail nemei wholesale one",
    "තොග වශයෙන් ගන්න මිල කීයද?",
  ]) {
    assert.equal(detectWholesaleIntent(s), true, `should fire: ${s}`);
  }
});

test("detectWholesaleIntent stays quiet on retail chat / single-item haggling", () => {
  for (const s of [
    "ekak kiyada?",
    "adu karanna puluwanda?",
    "last price eka kiyada?",
    "32 thiyenawada?",
    "black 2k one",
    "discount ekak nadda?",
  ]) {
    assert.equal(detectWholesaleIntent(s), false, `should NOT fire: ${s}`);
  }
});

test("detectDeliveryInquiry fires on delivery-time / arrival / dispatch asks", () => {
  for (const s of [
    "Order eka kawada enne?",
    "Order eka kawada wenkot ganna puluwanda?",
    "Kawadada labenne?",
    "Dawas keeyakin enawada?",
    "Delivery eka kawadada?",
    "Parcel eka enna kochchara kal yanawada?",
    "Ada order kaloth kawadada enne?",
    "Ikmanata ganna puluwanda?",
    "Me sathiye labaganna puluwanda?",
    "Dispatch karanne kawadada?",
    "Parcel eka dan koheda thiyenne?",
    "Where is my parcel?",
    "How many days for delivery?",
  ]) {
    assert.equal(detectDeliveryInquiry(s), true, `should fire: ${s}`);
  }
});

test("detectDeliveryInquiry stays quiet on stock / price / order chat", () => {
  for (const s of [
    "32 thiyenawada?",
    "black 2k one",
    "ekak kiyada?",
    "Size 38 stock thiyeda?",
    "colours monawada?",
    "ganna one",
    "COD puluwanda?",
  ]) {
    assert.equal(detectDeliveryInquiry(s), false, `should NOT fire: ${s}`);
  }
});

test("detectImageRequest fires on genuine 'show me' asks", () => {
  assert.deepEqual(detectImageRequest("size chart ewanna"), ["size-chart"]);
  assert.deepEqual(detectImageRequest("chart"), ["size-chart"]);
  assert.deepEqual(detectImageRequest("colours monawada?"), ["colours"]);
  assert.deepEqual(detectImageRequest("colours?"), ["colours"]);
  assert.deepEqual(detectImageRequest("photo ekak ewanna"), ["photos"]);
});

test("extractSize understands 28-44 incl. 38/40 and availability phrasing", () => {
  assert.equal(extractSize("40"), "40");
  assert.equal(extractSize("40 thiyada"), "40");
  assert.equal(extractSize("38 thiyenawada?"), "38");
  assert.equal(extractSize("ina 40"), "40");
  assert.equal(extractSize("size 44"), "44");
  assert.equal(extractSize("36"), "36");
  assert.equal(extractSize("hi dear"), null);
});

test("detectImageRequest ignores incidental colour/size while ordering", () => {
  // Stating a colour/size as part of an order must NOT be read as "show me the image"
  assert.deepEqual(detectImageRequest("black colour ekak one"), []);
  assert.deepEqual(detectImageRequest("mage size eka 34"), []);
  assert.deepEqual(detectImageRequest("ck xl black 2"), []);
});

test("detectColours maps Singlish/English + typos to catalog colours", () => {
  assert.deepEqual(detectColours("kalu navy beige"), ["Black", "Navy", "Beige"]);
  assert.deepEqual(detectColours("marron, ash, black"), ["Maroon", "Ash", "Black"]);
  assert.deepEqual(detectColours("navy blue"), ["Navy"]); // not Navy + Blue
  assert.deepEqual(detectColours("dark brown ekak"), ["Dark Brown"]); // not Brown twice
  assert.deepEqual(detectColours("brown ekak"), ["Brown"]); // plain brown → Brown, not Dark Brown
  assert.deepEqual(detectColours("brwn"), ["Brown"]); // typo tolerated
  assert.deepEqual(detectColours("hi dear"), []);
});

test("detectColourOrder captures per-colour qty and drops negated colours", () => {
  assert.deepEqual(detectColourOrder("black 2 navy 1"), [
    { colour: "Black", qty: 2 },
    { colour: "Navy", qty: 1 },
  ]);
  assert.deepEqual(detectColourOrder("black 2k ash"), [
    { colour: "Black", qty: 2 },
    { colour: "Ash", qty: 1 },
  ]);
  // a 2-digit size next to a colour is NOT a quantity
  assert.deepEqual(detectColourOrder("black 34"), [{ colour: "Black", qty: 1 }]);
  // "okkoma 2" applies to all
  assert.deepEqual(detectColourOrder("black navy okkoma 2"), [
    { colour: "Black", qty: 2 },
    { colour: "Navy", qty: 2 },
  ]);
  // negation drops the colour
  assert.deepEqual(detectColourOrder("maroon epa black navy"), [
    { colour: "Black", qty: 1 },
    { colour: "Navy", qty: 1 },
  ]);
});

test("sizesMentioned finds distinct 28-44 sizes only", () => {
  assert.deepEqual(sizesMentioned("34 black"), ["34"]);
  assert.deepEqual(sizesMentioned("34 and 36 ash"), ["34", "36"]);
  assert.deepEqual(sizesMentioned("black 2k navy"), []); // 2 is a qty, not a size
});
