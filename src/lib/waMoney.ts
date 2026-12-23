/*
 * Pure delivery-money logic for WhatsApp orders — NO DB, NO path aliases — so it
 * can be unit-tested directly (node:test can't resolve "@/…"). waPendingOrders.ts
 * imports computeMoney from here.
 *
 * Free delivery is PER PRODUCT: it's free when ANY single product's total quantity
 * (summed across its size/colour lines) reaches that product's freeDeliveryQty.
 * A product with no threshold (null/0) never grants free delivery.
 */

export const DELIVERY_RATE = Number(process.env.WA_DELIVERY_RATE || 450);

export function computeMoney(
  items: { qty: number; price: number; product?: string; freeDeliveryQty?: number | null }[]
) {
  const totalQty = items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
  const subtotal = items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0);
  // Sum quantity PER product (across its size/colour lines), then it's free when
  // any product reaches its own threshold. "Buy 3 Corduroy" = 2 Black + 1 Navy.
  const perProduct = new Map<string, { qty: number; threshold: number }>();
  for (const i of items) {
    const key = (i.product || "").trim().toLowerCase();
    const e = perProduct.get(key) ?? { qty: 0, threshold: 0 };
    e.qty += Number(i.qty) || 0;
    e.threshold = Math.max(e.threshold, Number(i.freeDeliveryQty) || 0);
    perProduct.set(key, e);
  }
  const free = [...perProduct.values()].some((e) => e.threshold > 0 && e.qty >= e.threshold);
  const deliveryFee = free ? 0 : DELIVERY_RATE;
  const deliveryCost = free ? DELIVERY_RATE : 0;
  return { subtotal, deliveryFee, deliveryCost, total: subtotal + deliveryFee, totalQty, free };
}
