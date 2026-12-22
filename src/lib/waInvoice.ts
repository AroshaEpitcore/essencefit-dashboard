import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import sharp from "sharp";

/*
 * Branded order-invoice PDF for the WhatsApp bot, sent to the customer as a
 * document when the owner places their order. Built with pdf-lib (embeds its own
 * fonts — no system/font-file dependency) + sharp (normalises the logo to PNG).
 *
 * IMPORTANT: every figure here comes from the SAME PendingOrder that places the
 * real order, so the invoice can never disagree with what was ordered.
 */

export type InvoiceItem = { qty: number; product: string; size: string; colour: string; price: number };
export type InvoiceData = {
  storeName: string;
  logoUrl?: string | null;
  orderNo: string;
  date: string;
  customerName?: string | null;
  customerPhone?: string | null;
  address?: string | null;
  items: InvoiceItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  footerContact?: string | null;
};

// pdf-lib's StandardFonts encode WinAnsi (Latin-1) only — strip anything else
// (e.g. a Sinhala WhatsApp name) so drawText never throws. Fixed labels are all
// English; only customer-supplied strings can contain other scripts.
function latin(s: string | null | undefined): string {
  return (s || "").replace(/[^\x20-\x7E\xA0-\xFF]/g, "").replace(/\s+/g, " ").trim();
}

const money = (n: number) => `Rs. ${Number(n || 0).toLocaleString("en-LK")}`;

/** Fetch the store logo and convert ANY format (webp/jpg/svg/png) to PNG bytes
 *  for pdf-lib.embedPng. Returns null on any failure (invoice still renders). */
async function fetchLogoPng(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const src = Buffer.from(await res.arrayBuffer());
    return await sharp(src).png().toBuffer();
  } catch {
    return null;
  }
}

/** Greedy word-wrap to a max width, returning the lines. */
function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Truncate a string to fit a width, adding "…" if cut. */
function fit(text: string, font: PDFFont, size: number, maxW: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxW) return text;
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(t + "…", size) > maxW) t = t.slice(0, -1);
  return t + "…";
}

export async function buildInvoicePdf(data: InvoiceData): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const W = 420, H = 595; // ~A5 portrait, in points
  const page: PDFPage = pdf.addPage([W, H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const dark = rgb(0.12, 0.12, 0.12);
  const grey = rgb(0.45, 0.45, 0.45);
  const line = rgb(0.85, 0.85, 0.85);
  const brand = rgb(0.13, 0.55, 0.33);

  const M = 40; // page margin
  const right = W - M;
  let y = H - 40;

  const text = (s: string, x: number, size: number, f: PDFFont, color = dark) =>
    page.drawText(s, { x, y: y, size, font: f, color });
  const rightText = (s: string, size: number, f: PDFFont, color = dark) =>
    page.drawText(s, { x: right - f.widthOfTextAtSize(s, size), y, size, font: f, color });
  const centerText = (s: string, size: number, f: PDFFont, color = dark) =>
    page.drawText(s, { x: (W - f.widthOfTextAtSize(s, size)) / 2, y, size, font: f, color });
  const hr = () => {
    page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 1, color: line });
  };

  // ---- Header: logo (or store name) ----
  const logoPng = data.logoUrl ? await fetchLogoPng(data.logoUrl) : null;
  if (logoPng) {
    try {
      const img = await pdf.embedPng(logoPng);
      const maxW = 150, maxH = 56;
      const s = Math.min(maxW / img.width, maxH / img.height, 1);
      const w = img.width * s, h = img.height * s;
      page.drawImage(img, { x: (W - w) / 2, y: y - h, width: w, height: h });
      y -= h + 12;
    } catch {
      /* fall through to the store name */
    }
  }
  const storeName = latin(data.storeName) || "EssenceFit";
  y -= 16;
  centerText(storeName, 17, bold);
  y -= 16;
  centerText("ORDER RECEIPT", 10, font, grey);
  y -= 22;
  hr();
  y -= 20;

  // ---- Order meta (left) + customer (right) ----
  const topY = y;
  text(`Order: ${latin(data.orderNo)}`, M, 9, bold);
  y -= 14;
  text(`Date: ${latin(data.date)}`, M, 9, font, grey);
  // right column
  y = topY;
  if (data.customerName) {
    rightText(fit(latin(data.customerName), bold, 9, 180), 9, bold);
    y -= 14;
  }
  if (data.customerPhone) {
    rightText(latin(data.customerPhone), 9, font, grey);
    y -= 14;
  }
  y = topY - 28;

  // ---- Address (wrapped) ----
  if (data.address) {
    for (const ln of wrap(latin(data.address), font, 9, W - M * 2)) {
      text(ln, M, 9, font, grey);
      y -= 12;
    }
    y -= 6;
  }

  // ---- Items table ----
  hr();
  y -= 16;
  const qtyX = right - 150; // quantity column
  const amtRightEdge = right; // amount right-aligned
  text("ITEM", M, 8, bold, grey);
  page.drawText("QTY", { x: qtyX, y, size: 8, font: bold, color: grey });
  page.drawText("AMOUNT", { x: amtRightEdge - bold.widthOfTextAtSize("AMOUNT", 8), y, size: 8, font: bold, color: grey });
  y -= 14;

  for (const it of data.items) {
    const label = latin(`${it.product} — ${it.size} / ${it.colour}`);
    text(fit(label, font, 10, qtyX - M - 8), M, 10, font);
    page.drawText(String(it.qty), { x: qtyX, y, size: 10, font });
    const amt = money(it.price * it.qty);
    page.drawText(amt, { x: amtRightEdge - font.widthOfTextAtSize(amt, 10), y, size: 10, font });
    y -= 16;
  }

  y -= 2;
  hr();
  y -= 18;

  // ---- Totals ----
  const totalRow = (label: string, value: string, f: PDFFont, color = dark) => {
    page.drawText(label, { x: qtyX - 40, y, size: 10, font: f, color });
    page.drawText(value, { x: amtRightEdge - f.widthOfTextAtSize(value, 10), y, size: 10, font: f, color });
    y -= 16;
  };
  totalRow("Subtotal", money(data.subtotal), font, grey);
  totalRow("Delivery", data.deliveryFee > 0 ? money(data.deliveryFee) : "FREE", font, grey);
  y -= 2;
  page.drawLine({ start: { x: qtyX - 40, y: y + 10 }, end: { x: right, y: y + 10 }, thickness: 1, color: line });
  totalRow("TOTAL", money(data.total), bold, brand);

  // ---- Footer ----
  y = 70;
  centerText("Thank you for choosing " + storeName + "! ", 10, font, grey);
  y -= 14;
  centerText("Cash on delivery · Island-wide", 9, font, grey);
  if (data.footerContact) {
    y -= 13;
    centerText(latin(data.footerContact), 9, font, grey);
  }

  const bytes = await pdf.save();
  return Buffer.from(bytes);
}
