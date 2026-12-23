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
import {
  sendWhatsAppText,
  uploadWhatsAppMedia,
  sendWhatsAppDocumentById,
} from "@/lib/waSend";
import { appendOutbound, appendOutboundDocId } from "@/lib/waConvo";
import { buildInvoicePdf } from "@/lib/waInvoice";
import { getPublicStoreSettings } from "@/lib/storeSettings";
import { fardarBranchNotice } from "@/lib/fardarBranches";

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
  // Defense in depth: never place an order with no delivery address / contact —
  // the details must be collected first (the bot shouldn't have saved it either).
  if (!p.address || !p.address.trim()) {
    return { ok: false, error: "No delivery address on this order — collect the customer's details before placing it." };
  }
  if (!p.phone || !p.phone.trim()) {
    return { ok: false, error: "No contact number on this order — collect the customer's details before placing it." };
  }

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
    // Follow-up: Sinhala delivery-handling notice (courier call + accept-only),
    // plus the customer's nearest Fardar branch + contacts (best-effort match on
    // their address; appends nothing if no confident match).
    const notice = DELIVERY_NOTICE + fardarBranchNotice(p.address);
    const noticeSent = await sendWhatsAppText(p.waId, notice);
    if (noticeSent) await appendOutbound(p.waId, notice);
  } catch (err) {
    console.error("[wa-orders] confirmation send failed:", err);
  }

  // Branded PDF invoice (same figures as the placed order — built from `p`).
  // Best-effort: a generation/send failure must never fail the placed order.
  try {
    await sendInvoicePdf(p, res.OrderId);
  } catch (err) {
    console.error("[wa-orders] invoice send failed:", err);
  }

  return { ok: true, orderId: res.OrderId };
}

const PUBLIC_BASE = process.env.WA_PUBLIC_BASE_URL || "https://essencefit.lk";

/** Build the branded PDF invoice from the placed pending order and WhatsApp it
 *  to the customer as a document. All figures come straight from `p`, so the
 *  invoice always matches the order that was placed. */
async function sendInvoicePdf(p: PendingOrder, orderId: string): Promise<void> {
  const settings = await getPublicStoreSettings();
  const rawLogo = settings.logo || settings.logoDark || settings.logoLight || "";
  const logoUrl = rawLogo
    ? rawLogo.startsWith("http")
      ? rawLogo
      : `${PUBLIC_BASE}${rawLogo.startsWith("/") ? "" : "/"}${rawLogo}`
    : null;

  const contact = settings.contactPhone || settings.social?.whatsapp || "";
  const pdf = await buildInvoicePdf({
    storeName: settings.storeName || "EssenceFit",
    logoUrl,
    // Short, customer-friendly reference derived from the real order id (works
    // whether the id is a UUID or a sequential number).
    orderNo: `#${orderId.slice(-8).toUpperCase()}`,
    date: new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
    customerName: p.customerName,
    customerPhone: p.phone,
    address: p.address,
    items: p.items.map((it) => ({
      qty: it.qty,
      product: it.product,
      size: it.size,
      colour: it.colour,
      price: it.price,
    })),
    subtotal: p.subtotal,
    deliveryFee: p.deliveryFee,
    total: p.total,
    footerContact: contact ? `Contact: ${contact}` : null,
  });

  const filename = "EssenceFit-Invoice.pdf";
  const mediaId = await uploadWhatsAppMedia(pdf, "application/pdf", filename);
  if (!mediaId) {
    console.error("[wa-orders] invoice upload to WhatsApp failed");
    return;
  }
  const wamid = await sendWhatsAppDocumentById(p.waId, mediaId, filename, "Your invoice 🧾");
  if (wamid) await appendOutboundDocId(p.waId, mediaId, filename, wamid);
}

export async function rejectWaPending(id: string): Promise<{ ok: true }> {
  await requireAdmin();
  await markRejected(id);
  return { ok: true };
}
