// Per-product free-delivery money logic. Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeMoney } from "../../src/lib/waMoney.ts";

const RATE = Number(process.env.WA_DELIVERY_RATE || 450);

test("no free-delivery offer → always paid, however many", () => {
  const m = computeMoney([{ product: "Plain Tee", qty: 5, price: 1000, freeDeliveryQty: null }]);
  assert.equal(m.free, false);
  assert.equal(m.deliveryFee, RATE);
  assert.equal(m.deliveryCost, 0);
});

test("below the product's threshold → paid", () => {
  const m = computeMoney([{ product: "Corduroy Shorts", qty: 2, price: 1500, freeDeliveryQty: 3 }]);
  assert.equal(m.free, false);
  assert.equal(m.deliveryFee, RATE);
});

test("reaching the threshold (split across colour lines) → free", () => {
  const m = computeMoney([
    { product: "Corduroy Shorts", qty: 2, price: 1500, freeDeliveryQty: 3 },
    { product: "Corduroy Shorts", qty: 1, price: 1500, freeDeliveryQty: 3 },
  ]);
  assert.equal(m.free, true);
  assert.equal(m.deliveryFee, 0);
  assert.equal(m.deliveryCost, RATE);
  assert.equal(m.subtotal, 4500);
});

test("mixed cart → free if ANY product hits its own N", () => {
  const m = computeMoney([
    { product: "Corduroy Shorts", qty: 2, price: 1500, freeDeliveryQty: 3 }, // not reached (needs 3)
    { product: "Ck Sport short", qty: 2, price: 1700, freeDeliveryQty: 2 }, // reached (needs 2)
  ]);
  assert.equal(m.free, true);
  assert.equal(m.deliveryFee, 0);
});

test("mixed cart → paid when no product reaches its N", () => {
  const m = computeMoney([
    { product: "Corduroy Shorts", qty: 2, price: 1500, freeDeliveryQty: 3 },
    { product: "Ck Sport short", qty: 1, price: 1700, freeDeliveryQty: 2 },
  ]);
  assert.equal(m.free, false);
  assert.equal(m.deliveryFee, RATE);
});

test("a zero/absent threshold never grants free delivery", () => {
  const m = computeMoney([{ product: "X", qty: 10, price: 100, freeDeliveryQty: 0 }]);
  assert.equal(m.free, false);
});
