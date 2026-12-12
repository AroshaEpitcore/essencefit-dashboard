"use server";

import { requireAdmin } from "@/lib/adminAuth";
import { createOrder, type OrderPayload } from "@/app/(main)/orders/actions";
import {
  listPendingOrders,
  getPendingOrder,
  markPlaced,
  markRejected,
  type PendingOrder,
} from "@/lib/waPendingOrders";
import { resolveVariant } from "@/lib/waStock";
import { sendWhatsAppText } from "@/lib/waSend";
import { appendOutbound } from "@/lib/waConvo";

/* Admin review of WhatsApp bot-collected orders (Phase 2c). */

/** Friendly order-confirmation message sent to the customer once the owner
 *  places the order. It's a reply inside the 24h window, so it's FREE. */
function confirmationText(p: PendingOrder): string {
  const lines = p.items
    .map((it) => `• ${it.qty} × ${it.product} — ${it.size} / ${it.colour}`)
    .join("\n");
  const money = (n: number) => `Rs. ${Number(n).toLocaleString("en-LK")}`;
  const delivery =
    p.deliveryFee > 0 ? `Delivery: ${money(p.deliveryFee)}` : "Free delivery 🚚 (3+ items)";
  const hi = p.customerName ? `, ${p.customerName}` : "";
  return (
    `✅ Order confirmed${hi}! 🙌\n\n` +
    `${lines}\n\n` +
    `Total: ${money(p.total)}\n${delivery}\n\n` +
    `We'll dispatch soon and share the tracking details. Thank you for choosing EssenceFit 🧡`
  );
}

/** Sinhala delivery-handling notice sent right after the confirmation: the
 *  courier will phone, please answer, and only confirm if you're sure you'll
 *  accept the parcel (a refused/returned parcel costs us ~Rs 900). */
const DELIVERY_NOTICE =
  `ඔබගේ ඇණවුම තහවුරු කිරීමෙන් පසු, බෙදාහැරීමේ ආයතනය මඟින් ඔබව දුරකථන ඇමතුමක් හරහා සම්බන්ධ කරගනු ඇත. එම ඇමතුමට කරුණාකර පිළිතුරු ලබා දෙන ලෙස කාරුණිකව ඉල්ලා සිටිමු.\n\n` +
  `යම් හෙයකින් ඔබගේ ඇණවුම භාරගැනීම ප්‍රතික්ෂේප කර නැවත අප වෙත එවනු ලැබුවහොත්, රු. 900ක පමණ මුදලක් අපට පාඩු සිදුවන බැවින්, ඔබගේ ඇණවුම භාරගැනීමට හැකි බව තහවුරු කරගෙන පමණක් ඇණවුම ලබාදෙන ලෙස කාරුණිකව ඉල්ලා සිටිමු.\n\n` +
  `ඔබගේ සහයෝගයට බොහොම ස්තූතියි! ❤️`;

export async function listWaPending(): Promise<PendingOrder[]> {
  await requireAdmin();
  return listPendingOrders("pending");
}

/** Place the real order (deducts stock via createOrder), then mark it placed. */
export async function placeWaPending(
  id: string
): Promise<{ ok: true; orderId: string } | { ok: false; error: string }> {
  await requireAdmin();
  const p = await getPendingOrder(id);
  if (!p) return { ok: false, error: "Pending order not found." };
  if (p.status !== "pending") return { ok: false, error: `Order is already ${p.status}.` };

  const items: OrderPayload["Items"] = [];
  for (const it of p.items) {
    let variantId = it.variantId;
    let price = it.price;
    if (!variantId) {
      const v = await resolveVariant(it.product, it.size, it.colour);
      if (!v) {
        return {
          ok: false,
          error: `Can't match "${it.product} / ${it.size} / ${it.colour}" to a product variant. Fix the colour/size and place it manually.`,
        };
      }
      variantId = v.variantId;
      price = v.sellingPrice;
    }
    items.push({ VariantId: variantId, Qty: it.qty, SellingPrice: price, PrintCost: 0, IsDtf: false });
  }

  const payload: OrderPayload = {
    Customer: p.customerName,
    CustomerPhone: p.phone,
    Address: p.address,
    PaymentStatus: "Pending",
    OrderDate: new Date().toISOString(),
    Subtotal: p.subtotal,
    ManualDiscount: 0,
    DeliverySaving: p.deliveryCost,
    Discount: 0,
    DeliveryFee: p.deliveryFee,
    DeliveryCost: p.deliveryCost,
    Total: p.total,
    Notes: `WhatsApp bot order · ${p.waId}`,
    Items: items,
  };

  const res = await createOrder(payload);
  if (!res.ok) return { ok: false, error: res.error };
  await markPlaced(id, res.OrderId);

  // Confirm to the customer on WhatsApp (free 24h-window reply). Best-effort —
  // a send failure (e.g. the window lapsed) must not fail the placed order.
  try {
    const text = confirmationText(p);
    const sent = await sendWhatsAppText(p.waId, text);
    if (sent) await appendOutbound(p.waId, text);
    // Follow-up: Sinhala delivery-handling notice (courier call + accept-only).
    const noticeSent = await sendWhatsAppText(p.waId, DELIVERY_NOTICE);
    if (noticeSent) await appendOutbound(p.waId, DELIVERY_NOTICE);
  } catch (err) {
    console.error("[wa-orders] confirmation send failed:", err);
  }

  return { ok: true, orderId: res.OrderId };
}

export async function rejectWaPending(id: string): Promise<{ ok: true }> {
  await requireAdmin();
  await markRejected(id);
  return { ok: true };
}
