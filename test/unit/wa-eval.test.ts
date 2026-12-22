/*
 * WhatsApp-bot evaluation runner — drives every message in wa-eval-corpus.ts
 * through the bot's pure parse/intent functions and asserts the labelled
 * outcome. This is the regression net: a prompt/detector tweak that re-breaks an
 * old comprehension bug fails here before it reaches a real customer.
 *
 * One node:test per corpus case (named by the message) so a failure points at
 * the exact message and the note explaining what it guards. A final summary
 * prints how many assertions ran per function.
 *
 * Run: npm run test:unit
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractSize,
  detectColours,
  detectColourOrder,
  sizesMentioned,
  detectImageRequest,
  detectWholesaleIntent,
  detectHumanRequest,
  detectCustomizationIntent,
  detectDeliveryInquiry,
  matchCatalog,
} from "../../src/lib/waReply.ts";
import { CORPUS, TEST_CATALOG, type EvalCase } from "./wa-eval-corpus.ts";

// Count assertions per function so the summary shows real coverage.
const ran: Record<string, number> = {};
const bump = (k: string) => (ran[k] = (ran[k] ?? 0) + 1);

/** Asserts every declared expectation on a case; undefined fields are skipped. */
function check(c: EvalCase) {
  const why = c.note ? ` — ${c.note}` : "";
  const ctx = (fn: string) => `[${fn}] "${c.msg}"${why}`;

  if (c.size !== undefined) {
    bump("extractSize");
    assert.equal(extractSize(c.msg), c.size, ctx("extractSize"));
  }
  if (c.product !== undefined) {
    bump("matchCatalog");
    assert.equal(matchCatalog(c.msg, TEST_CATALOG), c.product, ctx("matchCatalog"));
  }
  if (c.colours !== undefined) {
    bump("detectColours");
    assert.deepEqual(detectColours(c.msg), c.colours, ctx("detectColours"));
  }
  if (c.colourOrder !== undefined) {
    bump("detectColourOrder");
    assert.deepEqual(detectColourOrder(c.msg), c.colourOrder, ctx("detectColourOrder"));
  }
  if (c.sizes !== undefined) {
    bump("sizesMentioned");
    assert.deepEqual(sizesMentioned(c.msg), c.sizes, ctx("sizesMentioned"));
  }
  if (c.image !== undefined) {
    bump("detectImageRequest");
    assert.deepEqual(detectImageRequest(c.msg), c.image, ctx("detectImageRequest"));
  }
  if (c.wholesale !== undefined) {
    bump("detectWholesaleIntent");
    assert.equal(detectWholesaleIntent(c.msg), c.wholesale, ctx("detectWholesaleIntent"));
  }
  if (c.human !== undefined) {
    bump("detectHumanRequest");
    assert.equal(detectHumanRequest(c.msg), c.human, ctx("detectHumanRequest"));
  }
  if (c.custom !== undefined) {
    bump("detectCustomizationIntent");
    assert.equal(detectCustomizationIntent(c.msg), c.custom, ctx("detectCustomizationIntent"));
  }
  if (c.delivery !== undefined) {
    bump("detectDeliveryInquiry");
    assert.equal(detectDeliveryInquiry(c.msg), c.delivery, ctx("detectDeliveryInquiry"));
  }
}

for (const c of CORPUS) {
  test(`eval: ${c.msg}`, () => check(c));
}

test("eval corpus summary", () => {
  const total = Object.values(ran).reduce((a, b) => a + b, 0);
  const lines = Object.entries(ran)
    .sort((a, b) => b[1] - a[1])
    .map(([fn, n]) => `    ${fn.padEnd(24)} ${n}`);
  // eslint-disable-next-line no-console
  console.log(
    `\n  WA eval corpus: ${CORPUS.length} messages, ${total} assertions\n` +
      lines.join("\n") +
      "\n"
  );
  assert.ok(CORPUS.length > 0);
});
