"use server";

import { requireAdmin } from "@/lib/adminAuth";

import { getDb } from "@/lib/db";
import sql, { NVarChar, UniqueIdentifier, Int, Decimal, Transaction } from "@/lib/sqlShim";
import { sendOrderNotification, sendCustomerStatusUpdate, sendCustomerDeliveryUpdate } from "@/lib/orderNotify";
import { sortBySize } from "@/lib/sizeOrder";
import { UserFacingError, userErrorMessage } from "@/lib/userError";
import { getPublicStoreSettings } from "@/lib/storeSettings";
import { DELIVERY_STATUSES, type DeliveryStatus } from "./deliveryStatus";
import { checkRestricted, flagReturnCustomer } from "@/lib/returnCustomers";

// A parcel counts as "returned" (RTO) only once it was actually dispatched.
// These are the delivery states at/after "Handed to courier".
const DISPATCHED_DELIVERY_STATES = new Set(["Handed to courier", "Delivered", "Returned"]);

// Estimated loss when a dispatched parcel comes back: the courier charge we paid
// to send it + the charge to get it back (≈ the ~Rs 900 the shop quotes). Falls
// back to the standard rate each way when the order didn't record a delivery cost.
const RTO_RETURN_CHARGE = Number(process.env.WA_DELIVERY_RATE || 450);
function estimateRtoLoss(deliveryCost?: number | null, deliveryFee?: number | null): number {
  const outbound = Number(deliveryCost) || Number(deliveryFee) || RTO_RETURN_CHARGE;
  return outbound + RTO_RETURN_CHARGE;
}

/** Delivery-charge amounts for the order-entry dropdown — the base delivery fee
 *  plus each province's fee from Store Settings (values only, no province
 *  names), deduped and sorted, with 0 ("no delivery charge") first. */
export async function getDeliveryFeeOptions(): Promise<number[]> {
  await requireAdmin();
  const s = await getPublicStoreSettings();
  const vals = new Set<number>([0]);
  if (Number(s.deliveryFee)) vals.add(Number(s.deliveryFee));
  for (const p of s.deliveryProvinces ?? []) {
    if (Number(p?.fee)) vals.add(Number(p.fee));
  }
  return Array.from(vals).sort((a, b) => a - b);
}

/* Money-path mutations RETURN { ok, error } instead of throwing, because
   Next.js strips thrown Error messages from server actions in production —
   an admin would otherwise see a generic error instead of "Not enough stock.
   In stock: 2". Real bugs still throw (and stay masked — that's fine). */
type ActionResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

type OrderStatus = "Pending" | "Paid" | "Partial" | "Completed" | "Canceled";
export type OrderRange = "today" | "yesterday" | "last7" | "last30" | "all";

/* ---------- Lookups ---------- */

export async function getCategories() {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool.request().query(`
    SELECT Id, Name FROM Categories ORDER BY Name
  `);
  return res.recordset as { Id: string; Name: string }[];
}

export async function getProductsByCategory(categoryId: string) {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("cat", UniqueIdentifier, categoryId)
    .query(`
      SELECT Id, Name, SelectByImage, PrintOnDemand FROM Products
      WHERE CategoryId=@cat
      ORDER BY Name
    `);
  return res.recordset as { Id: string; Name: string; SelectByImage: boolean; PrintOnDemand: boolean }[];
}

/* Designs for a select-by-image product — each is a ProductVariants row tied to
   its image (size/colour NULL). Used by the admin order picker to add a design
   line directly (no size/colour cascade). Stock is blank-resolved. */
export async function getDesignsByProduct(productId: string) {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("pid", UniqueIdentifier, productId)
    .query(`
      SELECT pi.VariantId, pi.Url, pi.SortOrder,
             COALESCE(dbo.fn_available_qty(pi.VariantId), 0) AS Qty,
             COALESCE(v.SellingPrice, p.SellingPrice) AS SellingPrice
      FROM ProductImages pi
      JOIN ProductVariants v ON v.Id = pi.VariantId
      JOIN Products p ON p.Id = v.ProductId
      WHERE pi.ProductId=@pid AND pi.VariantId IS NOT NULL
      ORDER BY pi.SortOrder
    `);
  return res.recordset as { VariantId: string; Url: string; SortOrder: number; Qty: number; SellingPrice: number }[];
}

export async function getSizesByProduct(productId: string) {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("pid", UniqueIdentifier, productId)
    .query(`
      SELECT DISTINCT s.Id, s.Name
      FROM ProductVariants v
      JOIN Sizes s ON s.Id = v.SizeId
      WHERE v.ProductId=@pid
    `);
  return sortBySize(res.recordset as { Id: string; Name: string }[], (s) => s.Name);
}

export async function getColorsByProductAndSize(productId: string, sizeId: string) {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("pid", UniqueIdentifier, productId)
    .input("sid", UniqueIdentifier, sizeId)
    .query(`
      SELECT DISTINCT c.Id, c.Name
      FROM ProductVariants v
      JOIN Colors c ON c.Id = v.ColorId
      WHERE v.ProductId=@pid AND v.SizeId=@sid
      ORDER BY c.Name
    `);
  return res.recordset as { Id: string; Name: string }[];
}

export async function getVariant(productId: string, sizeId: string, colorId: string) {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("pid", UniqueIdentifier, productId)
    .input("sid", UniqueIdentifier, sizeId)
    .input("cid", UniqueIdentifier, colorId)
    .query(`
      SELECT v.Id AS VariantId,
        COALESCE(dbo.fn_available_qty(v.Id), 0) AS InStock,
        COALESCE(v.SellingPrice, p.SellingPrice) AS SellingPrice
      FROM ProductVariants v
      JOIN Products p ON p.Id = v.ProductId
      WHERE v.ProductId=@pid AND v.SizeId=@sid AND v.ColorId=@cid LIMIT 1
    `);

  return res.recordset[0] as
    | { VariantId: string; InStock: number; SellingPrice: number }
    | undefined;
}

export async function getVariantStockByProductAndSize(
  productId: string,
  sizeId: string
): Promise<Record<string, number>> {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("pid", UniqueIdentifier, productId)
    .input("sid", UniqueIdentifier, sizeId)
    .query(`
      SELECT v.ColorId,
             COALESCE(dbo.fn_available_qty(v.Id), 0) AS Qty
      FROM ProductVariants v
      WHERE v.ProductId=@pid AND v.SizeId=@sid
    `);

  const stockMap: Record<string, number> = {};
  res.recordset.forEach((row: any) => {
    stockMap[row.ColorId] = row.Qty;
  });

  return stockMap;
}

export async function getProductInfo(productId: string) {
  await requireAdmin();
  const pool = await getDb();
  const res = await pool
    .request()
    .input("pid", UniqueIdentifier, productId)
    .query(`
      SELECT Id, CategoryId
      FROM Products
      WHERE Id=@pid LIMIT 1
    `);

  return res.recordset[0] as { Id: string; CategoryId: string } | undefined;
}

/* ---------- Types ---------- */

export type OrderItemInput = {
  VariantId: string;
  Qty: number;
  SellingPrice: number;
  // DTF print line: made on a blank with a per-unit print (e.g. A3). When the
  // order becomes Paid/Completed the Sales row is tagged PaymentMethod='DTF' and
  // costed as blank + utilities + PrintCost. Defaults: not a print line.
  PrintCost?: number;
  IsDtf?: boolean;
};

export type OrderPayload = {
  Customer?: string | null;
  CustomerPhone?: string | null;
  SecondaryPhone?: string | null;
  Address?: string | null;
  WaybillId?: string | null;
  PackagePrintPrice?: number | null;
  Notes?: string | null;
  PaymentStatus: OrderStatus;
  OrderDate: string;

  Subtotal: number;
  ManualDiscount: number;
  DeliverySaving: number;   // legacy mirror of DeliveryCost (free-delivery amount)
  Discount: number;         // real discounts on goods only (NO delivery)
  DeliveryFee: number;      // delivery the customer pays (pass-through; excluded from P&L)
  DeliveryCost?: number;    // delivery the owner pays the courier on free delivery (a cost)
  Total: number;

  Items: OrderItemInput[];
};

/* ---------- Date range helper ---------- */

function rangeToFromTo(range: OrderRange): { from: Date | null; to: Date | null } {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

  if (range === "today") return { from: startToday, to: endToday };
  if (range === "yesterday") {
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const to = startToday;
    return { from, to };
  }
  if (range === "last7") return { from: new Date(now.getTime() - 7 * 86400000), to: null };
  if (range === "last30") return { from: new Date(now.getTime() - 30 * 86400000), to: null };
  return { from: null, to: null };
}

/* ---------- Recent Orders ---------- */

export async function getRecentOrders(limit: number = 20, range: OrderRange = "all") {
  await requireAdmin();
  const pool = await getDb();
  const { from, to } = rangeToFromTo(range);

  const req = pool.request().input("n", Int, limit);
  req.input("from", sql.DateTime2, from);
  req.input("to", sql.DateTime2, to);

  const res = await req.query(`
    SELECT o.Id,
      o.Customer,
      o.CustomerPhone,
      o.SecondaryPhone,
      o.Address,
      o.WaybillId,
      o.PackagePrintPrice,
      o.Notes,
      o.PaymentStatus,
      o.DeliveryStatus,
      o.OrderDate,
      o.CompletedAt,
      o.Subtotal,
      o.Discount,
      o.DeliveryFee,
      o.DeliveryCost,
      o.Total,
      (SELECT COUNT(*) FROM OrderItems oi WHERE oi.OrderId = o.Id) AS LineCount,
      (SELECT COUNT(*) FROM OrderItems oi WHERE oi.OrderId = o.Id AND oi.IsDtf) AS DtfLineCount,
      (SELECT COALESCE(SUM(oi.Qty * (
                COALESCE((SELECT z.CostPrice FROM ProductVariants z WHERE z.Id = dbo.fn_StockVariantId(oi.VariantId)), COALESCE(p2.CostPrice, 0))
                + COALESCE(p2.Utilities, 0)
                + CASE WHEN oi.IsDtf THEN COALESCE(oi.PrintCost, 0) ELSE 0 END
              )), 0)
       FROM OrderItems oi
       JOIN ProductVariants pv ON pv.Id = oi.VariantId
       JOIN Products p2 ON p2.Id = pv.ProductId
       WHERE oi.OrderId = o.Id) AS TotalCost
    FROM Orders o
    WHERE (@from IS NULL OR o.OrderDate >= @from)
      AND (@to IS NULL OR o.OrderDate < @to)
    ORDER BY o.OrderDate DESC LIMIT @n
  `);

  return res.recordset;
}

/* ---------- Order Details ---------- */

export async function getOrderDetails(orderId: string) {
  await requireAdmin();
  const pool = await getDb();

  const header = await pool
    .request()
    .input("Id", UniqueIdentifier, orderId)
    .query(`
      SELECT Id, Customer, CustomerPhone, SecondaryPhone, Address, WaybillId, PackagePrintPrice, Notes,
        PaymentStatus, DeliveryStatus, OrderDate,
        Subtotal, ManualDiscount, Discount, DeliveryFee, DeliveryCost, Total
      FROM Orders
      WHERE Id=@Id LIMIT 1
    `);

  if (!header.recordset[0]) throw new Error("Order not found");

  const items = await pool
    .request()
    .input("Id", UniqueIdentifier, orderId)
    .query(`
      SELECT
        oi.Id,
        oi.VariantId,
        oi.Qty,
        oi.SellingPrice,
        oi.PrintCost,
        oi.IsDtf,
        COALESCE((SELECT z.CostPrice FROM ProductVariants z WHERE z.Id = dbo.fn_StockVariantId(oi.VariantId)), COALESCE(p.CostPrice, 0))
          + COALESCE(p.Utilities, 0)
          + CASE WHEN oi.IsDtf THEN COALESCE(oi.PrintCost, 0) ELSE 0 END AS CostPrice,
        dbo.fn_available_qty(oi.VariantId) AS CurrentStock,
        p.Id          AS ProductId,
        p.CategoryId  AS CategoryId,
        v.SizeId      AS SizeId,
        v.ColorId     AS ColorId,

        p.Name AS ProductName,
        COALESCE((SELECT Url FROM ProductImages WHERE VariantId = oi.VariantId LIMIT 1), p.ImageUrl) AS LineImage,
        s.Name AS SizeName,
        c.Name AS ColorName
      FROM OrderItems oi
      JOIN ProductVariants v ON v.Id = oi.VariantId
      JOIN Products p ON p.Id = v.ProductId
      LEFT JOIN Sizes s ON s.Id = v.SizeId
      LEFT JOIN Colors c ON c.Id = v.ColorId
      WHERE oi.OrderId=@Id
      ORDER BY p.Name
    `);

  return { order: header.recordset[0], items: items.recordset };
}

/* ---------- Stock helpers ---------- */

// Reads the resolved (blank-aware) variant id, its current Qty and selling price
// for an ordered variant — used for both the stock write and the history row.
async function resolveStock(tx: Transaction, variantId: string) {
  const r = await new sql.Request(tx)
    .input("VariantId", UniqueIdentifier, variantId)
    .query(`
      SELECT dbo.fn_StockVariantId(@VariantId) AS StockVid,
             (SELECT z.Qty FROM ProductVariants z WHERE z.Id = dbo.fn_StockVariantId(@VariantId)) AS Qty,
             COALESCE((SELECT z.SellingPrice FROM ProductVariants z WHERE z.Id = dbo.fn_StockVariantId(@VariantId)), 0) AS SellingPrice
    `);
  return r.recordset[0] as { StockVid: string | null; Qty: number | null; SellingPrice: number } | undefined;
}

async function logStock(
  tx: Transaction,
  variantId: string,
  changeQty: number,
  reason: string,
  prevQty: number,
  price: number
) {
  await new sql.Request(tx)
    .input("VariantId", UniqueIdentifier, variantId)
    .input("ChangeQty", Int, changeQty)
    .input("Reason", NVarChar(50), reason)
    .input("PreviousQty", Int, prevQty)
    .input("NewQty", Int, prevQty + changeQty)
    .input("Price", Decimal(18, 2), price)
    .query(`INSERT INTO StockHistory (VariantId, ChangeQty, Reason, PreviousQty, NewQty, PriceAtChange, CreatedAt)
            VALUES (@VariantId, @ChangeQty, @Reason, @PreviousQty, @NewQty, @Price, now())`);
}

async function validateAndReduceStock(
  tx: Transaction,
  items: OrderItemInput[],
  reason: string,
  orderId: string
) {
  // Validate availability first (OWN + blank) so nothing deducts if any line is short.
  for (const it of items) {
    if (!it.Qty || it.Qty < 1) continue;
    const a = await new sql.Request(tx)
      .input("VariantId", UniqueIdentifier, it.VariantId)
      .query(`SELECT dbo.fn_available_qty(@VariantId) AS "Avail"`);
    const avail = Number(a.recordset[0]?.Avail ?? 0);
    if (it.Qty > avail) throw new UserFacingError(`Not enough stock. In stock: ${avail}`);
  }

  // Deduct OWN stock first, overflow to the blank — recording the split against
  // this order so a cancel/edit/delete restores each pool exactly. Atomic +
  // re-checked under a row lock inside deduct_stock, so concurrent orders can't
  // oversell past the availability check above.
  for (const it of items) {
    if (!it.Qty || it.Qty < 1) continue;
    const d = await new sql.Request(tx)
      .input("VariantId", UniqueIdentifier, it.VariantId)
      .input("Qty", Int, it.Qty)
      .input("RefId", UniqueIdentifier, orderId)
      .input("Reason", NVarChar(50), reason)
      .query(`SELECT dbo.deduct_stock(@VariantId, @Qty, @RefId, 'order', @Reason) AS "Ok"`);
    if (!d.recordset[0]?.Ok) throw new UserFacingError(`Not enough stock for an item in this order.`);
  }
}

async function restoreStockFromOrder(
  tx: Transaction,
  orderId: string,
  reason: string = "order-return"
) {
  // Reverse the recorded own/blank split exactly (orders deducted under the
  // split model). Returns the number of allocation rows reversed.
  const res = await new sql.Request(tx)
    .input("RefId", UniqueIdentifier, orderId)
    .input("Reason", NVarChar(50), reason)
    .query(`SELECT dbo.restore_stock(@RefId, @Reason) AS "N"`);
  if (Number(res.recordset[0]?.N ?? 0) > 0) return;

  // Legacy fallback: orders deducted before the split model have no allocation
  // recorded — restore the whole line qty to the resolved (blank) variant, as before.
  const items = await new sql.Request(tx)
    .input("OrderId", UniqueIdentifier, orderId)
    .query(`SELECT VariantId, Qty FROM OrderItems WHERE OrderId=@OrderId`);

  for (const it of items.recordset as Array<{ VariantId: string; Qty: number }>) {
    const v = await resolveStock(tx, it.VariantId);
    if (!v?.StockVid) continue; // nothing resolvable to restore
    const prev = v.Qty ?? 0;
    await new sql.Request(tx)
      .input("Vid", UniqueIdentifier, v.StockVid)
      .input("Qty", Int, it.Qty)
      .query(`UPDATE ProductVariants SET Qty = Qty + @Qty WHERE Id = @Vid`);
    await logStock(tx, v.StockVid, it.Qty, reason, prev, v.SellingPrice ?? 0);
  }
}

// Reconcile stock with the order's status: a non-Canceled order should hold stock;
// a Canceled one should not. Idempotent via Orders.StockDeducted.
async function reconcileOrderStock(
  tx: Transaction,
  orderId: string,
  newStatus: OrderStatus,
  items: OrderItemInput[]
) {
  const r = await new sql.Request(tx)
    .input("Id", UniqueIdentifier, orderId)
    .query(`SELECT StockDeducted FROM Orders WHERE Id=@Id LIMIT 1`);
  const deducted = !!r.recordset[0]?.StockDeducted;
  const shouldDeduct = newStatus !== "Canceled";

  if (shouldDeduct && !deducted) {
    await validateAndReduceStock(tx, items, "order-sale", orderId);
    await new sql.Request(tx).input("Id", UniqueIdentifier, orderId)
      .query(`UPDATE Orders SET StockDeducted = true WHERE Id=@Id`);
  } else if (!shouldDeduct && deducted) {
    await restoreStockFromOrder(tx, orderId, "order-cancel");
    await new sql.Request(tx).input("Id", UniqueIdentifier, orderId)
      .query(`UPDATE Orders SET StockDeducted = false WHERE Id=@Id`);
  }
}

/* ---------- Customer upsert inside TX ---------- */

async function upsertCustomerTx(
  tx: Transaction,
  name?: string | null,
  phone?: string | null,
  address?: string | null
): Promise<string | null> {
  const n = (name ?? "").trim();
  const p = (phone ?? "").trim();
  const a = (address ?? "").trim();

  if (!n && !p) return null;

  if (p) {
    const existing = await new sql.Request(tx)
      .input("Phone", NVarChar(50), p)
      .query(`SELECT Id FROM Customers WHERE Phone=@Phone LIMIT 1`);

    if (existing.recordset.length) {
      const id = existing.recordset[0].Id as string;

      await new sql.Request(tx)
        .input("Id", UniqueIdentifier, id)
        .input("Name", NVarChar(200), n || null)
        .input("Address", NVarChar(500), a || null)
        .query(`
          UPDATE Customers
          SET Name = COALESCE(@Name, Name),
              Address = COALESCE(@Address, Address)
          WHERE Id=@Id
        `);

      return id;
    }
  }

  const newId = crypto.randomUUID();
  await new sql.Request(tx)
    .input("Id", UniqueIdentifier, newId)
    .input("Name", NVarChar(200), n || (p ? `Customer ${p}` : "Customer"))
    .input("Phone", NVarChar(50), p || null)
    .input("Address", NVarChar(500), a || null)
    .query(`INSERT INTO Customers (Id, Name, Phone, Address) VALUES (@Id, @Name, @Phone, @Address)`);

  return newId;
}

/* ---------- Sales helpers ---------- */

function shouldCreateSales(status: OrderStatus) {
  return status === "Paid" || status === "Completed";
}

// Real per-unit cost for a variant: prefer the resolved stock (blank)
// variant's own CostPrice, else the product's, plus the product's Utilities.
// Resolving via fn_StockVariantId means a linked/signature product (whose own
// CostPrice is often 0) correctly picks up its blank's real cost.
async function resolveUnitCost(tx: Transaction, variantId: string): Promise<number> {
  const r = await new sql.Request(tx)
    .input("VariantId", UniqueIdentifier, variantId)
    .query(`
      SELECT COALESCE(
               (SELECT z.CostPrice FROM ProductVariants z WHERE z.Id = dbo.fn_StockVariantId(@VariantId)),
               p.CostPrice, 0
             ) + COALESCE(p.Utilities, 0) AS UnitCost
      FROM ProductVariants v
      JOIN Products p ON p.Id = v.ProductId
      WHERE v.Id = @VariantId
    `);
  return Number(r.recordset[0]?.UnitCost ?? 0);
}

async function insertSalesRows(
  tx: Transaction,
  orderId: string,
  status: OrderStatus,
  orderDate: Date,
  items: OrderItemInput[]
) {
  for (const it of items) {
    // DTF print line: cost = blank + utilities (resolveUnitCost) + per-unit print;
    // tag it 'DTF' so it rolls into the DTF dashboard tiles. Plain lines are 'Order'.
    const printCost = it.IsDtf ? Number(it.PrintCost ?? 0) : 0;
    const unitCost = (await resolveUnitCost(tx, it.VariantId)) + printCost;
    const paymentMethod = it.IsDtf ? "DTF" : "Order";
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, crypto.randomUUID())
      .input("OrderId", UniqueIdentifier, orderId)
      .input("VariantId", UniqueIdentifier, it.VariantId)
      .input("Qty", Int, it.Qty)
      .input("SellingPrice", Decimal(18, 2), it.SellingPrice)
      .input("CostPrice", Decimal(18, 2), unitCost)
      .input("PaymentMethod", NVarChar(50), paymentMethod)
      .input("PaymentStatus", NVarChar(20), status)
      .input("SaleDate", sql.DateTime2(7), orderDate)
      .query(`
        INSERT INTO Sales (Id, OrderId, VariantId, Qty, SellingPrice, CostPrice, PaymentMethod, PaymentStatus, SaleDate)
        VALUES (@Id, @OrderId, @VariantId, @Qty, @SellingPrice, @CostPrice, @PaymentMethod, @PaymentStatus, @SaleDate)
      `);
  }
}

async function deleteSalesForOrder(tx: Transaction, orderId: string) {
  await new sql.Request(tx)
    .input("OrderId", UniqueIdentifier, orderId)
    .query(`DELETE FROM Sales WHERE OrderId=@OrderId`);
}

/* ---------- CREATE Order ---------- */

export async function createOrder(payload: OrderPayload): Promise<ActionResult<{ OrderId: string }>> {
  await requireAdmin();
  if (!payload.Items?.length) return { ok: false, error: "No items in order." };

  // Return-customer gate — blocks a customer an admin has restricted, no matter
  // the phone format. Covers both admin manual entry and WhatsApp placement
  // (placeWaPending runs through here), so a blocked number can't slip in via WA.
  const block = await checkRestricted(payload.CustomerPhone, payload.Customer);
  if (block.restricted) {
    return {
      ok: false,
      error: `This customer is restricted and cannot place orders${
        block.reason ? ` — ${block.reason}` : ""
      }. Review them in Return Customers to unrestrict if appropriate.`,
    };
  }

  const pool = await getDb();
  const tx = new Transaction(pool);

  try {
    await tx.begin();

    const orderId = crypto.randomUUID();
    const orderDate = new Date(payload.OrderDate);

    const customerId = await upsertCustomerTx(
      tx,
      payload.Customer ?? null,
      payload.CustomerPhone ?? null,
      payload.Address ?? null
    );

    const completedAt = shouldCreateSales(payload.PaymentStatus) ? orderDate : null;

    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .input("Customer", NVarChar(200), payload.Customer ?? null)
      .input("CustomerPhone", NVarChar(20), payload.CustomerPhone ?? null)
      .input("SecondaryPhone", NVarChar(20), payload.SecondaryPhone ?? null)
      .input("Address", NVarChar(300), payload.Address ?? null)
      .input("WaybillId", NVarChar(100), payload.WaybillId ?? null)
      .input("PackagePrintPrice", Decimal(18, 2), payload.PackagePrintPrice ?? 0)
      .input("Notes", NVarChar(500), payload.Notes ?? null)
      .input("CustomerId", UniqueIdentifier, customerId)
      .input("PaymentStatus", NVarChar(20), payload.PaymentStatus)
      .input("OrderDate", sql.DateTime2(7), orderDate)
      .input("CompletedAt", sql.DateTime2(7), completedAt)
      .input("Subtotal", Decimal(18, 2), payload.Subtotal)
      .input("ManualDiscount", Decimal(18, 2), payload.ManualDiscount)
      .input("Discount", Decimal(18, 2), payload.Discount)
      .input("DeliveryFee", Decimal(18, 2), payload.DeliveryFee)
      .input("DeliveryCost", Decimal(18, 2), payload.DeliveryCost ?? 0)
      .input("Total", Decimal(18, 2), payload.Total)
      .query(`
        INSERT INTO Orders (Id, Customer, CustomerPhone, SecondaryPhone, Address, WaybillId, PackagePrintPrice, Notes, CustomerId, PaymentStatus, OrderDate, CompletedAt, Subtotal, ManualDiscount, Discount, DeliveryFee, DeliveryCost, Total)
        VALUES (@Id, @Customer, @CustomerPhone, @SecondaryPhone, @Address, @WaybillId, @PackagePrintPrice, @Notes, @CustomerId, @PaymentStatus, @OrderDate, @CompletedAt, @Subtotal, @ManualDiscount, @Discount, @DeliveryFee, @DeliveryCost, @Total)
      `);

    await validateAndReduceStock(tx, payload.Items, "order-sale", orderId);

    for (const it of payload.Items) {
      await new sql.Request(tx)
        .input("Id", UniqueIdentifier, crypto.randomUUID())
        .input("OrderId", UniqueIdentifier, orderId)
        .input("VariantId", UniqueIdentifier, it.VariantId)
        .input("Qty", Int, it.Qty)
        .input("SellingPrice", Decimal(18, 2), it.SellingPrice)
        .input("PrintCost", Decimal(18, 2), it.IsDtf ? Number(it.PrintCost ?? 0) : 0)
        .input("IsDtf", sql.Bit, it.IsDtf ? 1 : 0)
        .query(`
          INSERT INTO OrderItems (Id, OrderId, VariantId, Qty, SellingPrice, PrintCost, IsDtf)
          VALUES (@Id, @OrderId, @VariantId, @Qty, @SellingPrice, @PrintCost, @IsDtf)
        `);
    }

    // ✅ only create sales when status is Paid or Completed
    if (shouldCreateSales(payload.PaymentStatus)) {
      await insertSalesRows(tx, orderId, payload.PaymentStatus, orderDate, payload.Items);
    }

    // Log the initial status
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, crypto.randomUUID())
      .input("OrderId", UniqueIdentifier, orderId)
      .input("OldStatus", NVarChar(50), null)
      .input("NewStatus", NVarChar(50), payload.PaymentStatus)
      .input("ChangedAt", sql.DateTime2(7), new Date())
      .query(`
        INSERT INTO OrderStatusLogs (Id, OrderId, OldStatus, NewStatus, ChangedAt)
        VALUES (@Id, @OrderId, @OldStatus, @NewStatus, @ChangedAt)
      `);

    await tx.commit();

    const namedItems = await pool
      .request()
      .input("Ids", payload.Items.map((it) => it.VariantId))
      .query(`
        SELECT v.Id AS VariantId, p.Name AS ProductName, s.Name AS SizeName, c.Name AS ColorName
        FROM ProductVariants v
        JOIN Products p ON p.Id = v.ProductId
        LEFT JOIN Sizes s ON s.Id = v.SizeId
        LEFT JOIN Colors c ON c.Id = v.ColorId
        WHERE v.Id = ANY(@Ids::uuid[])
      `);
    const nameByVariant = new Map(
      namedItems.recordset.map((r: any) => [
        r.VariantId,
        [r.SizeName, r.ColorName].filter(Boolean).join(" / ") ? `${r.ProductName} (${[r.SizeName, r.ColorName].filter(Boolean).join(" / ")})` : r.ProductName,
      ])
    );

    await sendOrderNotification({
      subject: `New order entered — ${payload.Customer ?? "Customer"}`,
      heading: "New Admin-Entered Order",
      lines: [
        `Customer: ${payload.Customer ?? "—"}`,
        `Phone: ${payload.CustomerPhone ?? "—"}`,
        `Total: Rs ${Number(payload.Total).toFixed(2)}`,
      ],
      items: payload.Items.map((it) => ({
        name: nameByVariant.get(it.VariantId) ?? "Item",
        qty: it.Qty,
        price: it.SellingPrice,
      })),
      adminPath: "/orders",
    });

    // Auto-create dispatch message if WaybillId is provided
    if (payload.WaybillId?.trim()) {
      try {
        const dispatchPool = await getDb();
        await dispatchPool
          .request()
          .input("Id", UniqueIdentifier, crypto.randomUUID())
          .input("OrderId", UniqueIdentifier, orderId)
          .input("WaybillId", NVarChar(100), payload.WaybillId.trim())
          .input("CustomerName", NVarChar(200), payload.Customer ?? null)
          .input("CustomerPhone", NVarChar(20), payload.CustomerPhone ?? null)
          .query(`
            INSERT INTO DispatchMessages (Id, OrderId, WaybillId, CustomerName, CustomerPhone)
            VALUES (@Id, @OrderId, @WaybillId, @CustomerName, @CustomerPhone)
          `);
      } catch (dispatchErr) {
        console.error("[Dispatch] Failed to insert dispatch message:", dispatchErr);
      }
    }

    return { ok: true, OrderId: orderId };
  } catch (err) {
    try { await tx.rollback(); } catch {}
    const msg = userErrorMessage(err);
    if (msg) return { ok: false, error: msg };
    throw err;
  }
}

/* ---------- UPDATE Order Status ---------- */

// Throwing core — internal/external callers that want to wrap their own result
// (web-orders) call this; the exported wrapper below returns { ok, error }.
export async function updateOrderStatusCore(orderId: string, newStatus: OrderStatus) {
  await requireAdmin();
  const pool = await getDb();
  const tx = new Transaction(pool);

  try {
    await tx.begin();

    // Get old status first for logging
    const oldStatusResult = await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .query(`SELECT PaymentStatus FROM Orders WHERE Id=@Id LIMIT 1`);
    const oldStatus = oldStatusResult.recordset[0]?.PaymentStatus || null;

    // update order status + set CompletedAt if Paid/Completed
    const shouldSetCompleted = newStatus === "Paid" || newStatus === "Completed";
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .input("Status", NVarChar(20), newStatus)
      .input("CompletedAt", sql.DateTime2(7), shouldSetCompleted ? new Date() : null)
      .query(`
        UPDATE Orders
        SET PaymentStatus=@Status,
            CompletedAt = CASE
              WHEN @CompletedAt IS NOT NULL AND CompletedAt IS NULL THEN @CompletedAt
              WHEN @CompletedAt IS NULL THEN NULL
              ELSE CompletedAt
            END
        WHERE Id=@Id
      `);

    // Log the status change
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, crypto.randomUUID())
      .input("OrderId", UniqueIdentifier, orderId)
      .input("OldStatus", NVarChar(50), oldStatus)
      .input("NewStatus", NVarChar(50), newStatus)
      .input("ChangedAt", sql.DateTime2(7), new Date())
      .query(`
        INSERT INTO OrderStatusLogs (Id, OrderId, OldStatus, NewStatus, ChangedAt)
        VALUES (@Id, @OrderId, @OldStatus, @NewStatus, @ChangedAt)
      `);

    // Current order items — reused for stock reconciliation and sales
    const itemsRes = await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .query(`SELECT VariantId, Qty, SellingPrice, PrintCost, IsDtf FROM OrderItems WHERE OrderId=@Id`);
    const mapped = itemsRes.recordset as Array<{ VariantId: string; Qty: number; SellingPrice: number; PrintCost: number; IsDtf: boolean }>;

    // Cancel → return stock to the pool; reactivate → re-deduct (idempotent via StockDeducted)
    await reconcileOrderStock(tx, orderId, newStatus, mapped);

    // always remove old sales rows
    await deleteSalesForOrder(tx, orderId);

    // if new status is Paid/Completed, recreate sales rows using current order items
    // Use CURRENT date for SaleDate so it shows in today's dashboard
    if (shouldCreateSales(newStatus)) {
      const saleDate = new Date(); // Use NOW, not the original OrderDate
      await insertSalesRows(tx, orderId, newStatus, saleDate, mapped);
    }

    await tx.commit();

    // Tell the customer about meaningful transitions (fire-and-forget — the
    // sender swallows every failure, so email can never break a status change).
    if (oldStatus !== newStatus && (newStatus === "Paid" || newStatus === "Completed" || newStatus === "Canceled")) {
      const c = await pool
        .request()
        .input("Id", UniqueIdentifier, orderId)
        .query(`SELECT Customer, CustomerPhone, CustomerEmail, DeliveryStatus, DeliveryCost, DeliveryFee FROM Orders WHERE Id=@Id LIMIT 1`);
      const row = c.recordset[0];
      if (row?.CustomerEmail) {
        await sendCustomerStatusUpdate({
          to: row.CustomerEmail,
          customerName: row.Customer || "",
          orderRef: String(orderId).slice(0, 8).toUpperCase(),
          status: newStatus,
        });
      }

      // Canceling an order that was ALREADY dispatched = the parcel is coming
      // back to us (RTO) → flag for review (flag only; NEVER auto-blocks). A
      // pre-dispatch cancellation is NOT an RTO and is deliberately ignored.
      if (newStatus === "Canceled" && row && DISPATCHED_DELIVERY_STATES.has(row.DeliveryStatus)) {
        try {
          await flagReturnCustomer({
            phone: row.CustomerPhone,
            name: row.Customer,
            source: "cancel",
            reason: "Order canceled after dispatch",
            orderId,
            loss: estimateRtoLoss(row.DeliveryCost, row.DeliveryFee),
          });
        } catch (e) {
          console.error("[returnCustomers] flag on cancel failed:", e);
        }
      }
    }

    return true;
  } catch (err) {
    try { await tx.rollback(); } catch {}
    throw err;
  }
}

// Exported wrapper — returns the reason (e.g. re-deducting stock on reactivate
// fails) as data so the admin toast shows it instead of a masked error.
export async function updateOrderStatus(
  orderId: string,
  newStatus: OrderStatus
): Promise<ActionResult> {
  try {
    await updateOrderStatusCore(orderId, newStatus);
    return { ok: true };
  } catch (err) {
    const msg = userErrorMessage(err);
    if (msg) return { ok: false, error: msg };
    throw err;
  }
}

/* ---------- UPDATE Delivery Status ---------- */

// Delivery status is independent of PaymentStatus — it never creates/deletes
// sales rows or touches stock. It just records the physical fulfillment journey
// and (for meaningful transitions) emails the customer. Returns { ok, error }.
export async function updateDeliveryStatus(
  orderId: string,
  newStatus: DeliveryStatus
): Promise<ActionResult> {
  await requireAdmin();
  if (!DELIVERY_STATUSES.includes(newStatus)) {
    return { ok: false, error: "Invalid delivery status." };
  }

  const pool = await getDb();
  try {
    const prev = await pool
      .request()
      .input("Id", UniqueIdentifier, orderId)
      .query(`SELECT DeliveryStatus, Customer, CustomerPhone, CustomerEmail, DeliveryCost, DeliveryFee FROM Orders WHERE Id=@Id LIMIT 1`);
    const row = prev.recordset[0];
    if (!row) return { ok: false, error: "Order not found." };
    const oldStatus = row.DeliveryStatus ?? null;

    await pool
      .request()
      .input("Id", UniqueIdentifier, orderId)
      .input("Status", NVarChar(50), newStatus)
      .query(`UPDATE Orders SET DeliveryStatus=@Status WHERE Id=@Id`);

    // Audit trail — also surfaces on the customer's order "Status history".
    // Best-effort: a logging failure must never block the status change.
    if (oldStatus !== newStatus) {
      try {
        await pool
          .request()
          .input("Id", UniqueIdentifier, crypto.randomUUID())
          .input("OrderId", UniqueIdentifier, orderId)
          .input("OldStatus", NVarChar(50), oldStatus)
          .input("NewStatus", NVarChar(50), newStatus)
          .input("ChangedAt", sql.DateTime2(7), new Date())
          .query(`
            INSERT INTO OrderStatusLogs (Id, OrderId, OldStatus, NewStatus, ChangedAt)
            VALUES (@Id, @OrderId, @OldStatus, @NewStatus, @ChangedAt)
          `);
      } catch (logErr) {
        console.error("[deliveryStatus] failed to log change", logErr);
      }

      // Fire-and-forget customer email (the sender swallows all failures).
      if (row.CustomerEmail) {
        await sendCustomerDeliveryUpdate({
          to: row.CustomerEmail,
          customerName: row.Customer || "",
          orderRef: String(orderId).slice(0, 8).toUpperCase(),
          status: newStatus,
        });
      }

      // PRIMARY RTO signal: a dispatched parcel marked "Returned" came back to
      // us → flag the customer for review (flag only; NEVER auto-blocks). This
      // is the genuine post-dispatch return the RTO system is built around.
      if (newStatus === "Returned") {
        try {
          await flagReturnCustomer({
            phone: row.CustomerPhone,
            name: row.Customer,
            source: "returned",
            reason: "Parcel returned (RTO)",
            orderId,
            loss: estimateRtoLoss(row.DeliveryCost, row.DeliveryFee),
          });
        } catch (e) {
          console.error("[returnCustomers] flag on delivery-returned failed:", e);
        }
      }
    }

    return { ok: true };
  } catch (err) {
    const msg = userErrorMessage(err);
    if (msg) return { ok: false, error: msg };
    throw err;
  }
}

/* ---------- EDIT Order ---------- */

export async function updateOrder(orderId: string, payload: OrderPayload): Promise<ActionResult> {
  await requireAdmin();
  if (!payload.Items?.length) return { ok: false, error: "No items in order." };

  const pool = await getDb();
  const tx = new Transaction(pool);

  try {
    await tx.begin();

    // restore old stock only if this order currently holds stock (a Canceled
    // order has already been restored — don't double-restore)
    const dedRes = await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .query(`SELECT StockDeducted FROM Orders WHERE Id=@Id LIMIT 1`);
    if (dedRes.recordset[0]?.StockDeducted) await restoreStockFromOrder(tx, orderId, "order-return");

    // remove old items and sales
    await new sql.Request(tx).input("OrderId", UniqueIdentifier, orderId)
      .query(`DELETE FROM OrderItems WHERE OrderId=@OrderId`);

    await deleteSalesForOrder(tx, orderId);

    const orderDate = new Date(payload.OrderDate);

    const customerId = await upsertCustomerTx(
      tx,
      payload.Customer ?? null,
      payload.CustomerPhone ?? null,
      payload.Address ?? null
    );

    // update order header
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .input("Customer", NVarChar(200), payload.Customer ?? null)
      .input("CustomerPhone", NVarChar(20), payload.CustomerPhone ?? null)
      .input("SecondaryPhone", NVarChar(20), payload.SecondaryPhone ?? null)
      .input("Address", NVarChar(300), payload.Address ?? null)
      .input("WaybillId", NVarChar(100), payload.WaybillId ?? null)
      .input("PackagePrintPrice", Decimal(18, 2), payload.PackagePrintPrice ?? 0)
      .input("Notes", NVarChar(500), payload.Notes ?? null)
      .input("CustomerId", UniqueIdentifier, customerId)
      .input("PaymentStatus", NVarChar(20), payload.PaymentStatus)
      .input("OrderDate", sql.DateTime2(7), orderDate)
      .input("Subtotal", Decimal(18, 2), payload.Subtotal)
      .input("ManualDiscount", Decimal(18, 2), payload.ManualDiscount)
      .input("Discount", Decimal(18, 2), payload.Discount)
      .input("DeliveryFee", Decimal(18, 2), payload.DeliveryFee)
      .input("DeliveryCost", Decimal(18, 2), payload.DeliveryCost ?? 0)
      .input("Total", Decimal(18, 2), payload.Total)
      .query(`
        UPDATE Orders
        SET Customer=@Customer,
            CustomerPhone=@CustomerPhone,
            SecondaryPhone=@SecondaryPhone,
            Address=@Address,
            WaybillId=@WaybillId,
            PackagePrintPrice=@PackagePrintPrice,
            Notes=@Notes,
            CustomerId=@CustomerId,
            PaymentStatus=@PaymentStatus,
            OrderDate=@OrderDate,
            Subtotal=@Subtotal,
            ManualDiscount=@ManualDiscount,
            Discount=@Discount,
            DeliveryFee=@DeliveryFee,
            DeliveryCost=@DeliveryCost,
            Total=@Total
        WHERE Id=@Id
      `);

    // reduce stock for new items unless the order is Canceled; keep the flag in sync
    const shouldDeduct = payload.PaymentStatus !== "Canceled";
    if (shouldDeduct) await validateAndReduceStock(tx, payload.Items, "order-sale", orderId);
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .input("Ded", sql.Bit, shouldDeduct ? 1 : 0)
      .query(`UPDATE Orders SET StockDeducted=@Ded WHERE Id=@Id`);

    // insert new items
    for (const it of payload.Items) {
      await new sql.Request(tx)
        .input("Id", UniqueIdentifier, crypto.randomUUID())
        .input("OrderId", UniqueIdentifier, orderId)
        .input("VariantId", UniqueIdentifier, it.VariantId)
        .input("Qty", Int, it.Qty)
        .input("SellingPrice", Decimal(18, 2), it.SellingPrice)
        .input("PrintCost", Decimal(18, 2), it.IsDtf ? Number(it.PrintCost ?? 0) : 0)
        .input("IsDtf", sql.Bit, it.IsDtf ? 1 : 0)
        .query(`
          INSERT INTO OrderItems (Id, OrderId, VariantId, Qty, SellingPrice, PrintCost, IsDtf)
          VALUES (@Id, @OrderId, @VariantId, @Qty, @SellingPrice, @PrintCost, @IsDtf)
        `);
    }

    // ✅ only create sales when Paid/Completed
    if (shouldCreateSales(payload.PaymentStatus)) {
      await insertSalesRows(tx, orderId, payload.PaymentStatus, orderDate, payload.Items);
    }

    await tx.commit();
    return { ok: true };
  } catch (err) {
    try { await tx.rollback(); } catch {}
    const msg = userErrorMessage(err);
    if (msg) return { ok: false, error: msg };
    throw err;
  }
}

/* ---------- DELETE Order ---------- */

export async function deleteOrder(orderId: string): Promise<ActionResult> {
  await requireAdmin();
  const pool = await getDb();
  const tx = new Transaction(pool);

  try {
    await tx.begin();

    // Capture the customer before the row is gone, so a deleted order can be
    // flagged into Return Customers for review (flag only; never auto-blocks).
    const delCust = await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .query(`SELECT Customer, CustomerPhone, StockDeducted, DeliveryStatus, DeliveryCost, DeliveryFee FROM Orders WHERE Id=@Id LIMIT 1`);
    const delRow = delCust.recordset[0];

    // only return stock if this order currently holds it (Canceled already restored)
    if (delRow?.StockDeducted) await restoreStockFromOrder(tx, orderId, "order-return");

    await new sql.Request(tx).input("OrderId", UniqueIdentifier, orderId)
      .query(`DELETE FROM OrderItems WHERE OrderId=@OrderId`);

    await deleteSalesForOrder(tx, orderId);

    await new sql.Request(tx).input("OrderId", UniqueIdentifier, orderId)
      .query(`DELETE FROM OrderStatusLogs WHERE OrderId=@OrderId`);

    await new sql.Request(tx).input("OrderId", UniqueIdentifier, orderId)
      .query(`DELETE FROM DispatchMessages WHERE OrderId=@OrderId`);

    await new sql.Request(tx).input("Id", UniqueIdentifier, orderId)
      .query(`DELETE FROM Orders WHERE Id=@Id`);

    await tx.commit();

    // Deleting a DISPATCHED order means that parcel went out and won't complete
    // (effectively an RTO) → flag for review. Deleting a pre-dispatch order is
    // not an RTO and is ignored.
    if (delRow && DISPATCHED_DELIVERY_STATES.has(delRow.DeliveryStatus)) {
      try {
        await flagReturnCustomer({
          phone: delRow.CustomerPhone,
          name: delRow.Customer,
          source: "delete",
          reason: "Dispatched order deleted",
          orderId,
          loss: estimateRtoLoss(delRow.DeliveryCost, delRow.DeliveryFee),
        });
      } catch (e) {
        console.error("[returnCustomers] flag on delete failed:", e);
      }
    }

    return { ok: true };
  } catch (err) {
    try { await tx.rollback(); } catch {}
    const msg = userErrorMessage(err);
    if (msg) return { ok: false, error: msg };
    throw err;
  }
}
