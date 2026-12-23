"use server";

import bcrypt from "bcryptjs";
import { getDb, sql } from "@/lib/db";
import { getPublicStoreSettings } from "@/lib/storeSettings";
import { getCurrentCustomer, setSessionCookie } from "@/lib/customerAuth";
import { sendOrderNotification, sendCustomerOrderConfirmation, sendCustomerWelcome } from "@/lib/orderNotify";
import { UserFacingError, userErrorMessage } from "@/lib/userError";
import { consumeRateLimit } from "@/lib/rateLimit";
import { checkRestricted } from "@/lib/returnCustomers";

const { UniqueIdentifier, NVarChar, Int, Decimal } = sql;

export type CheckoutConfig = {
  deliveryFee: number;
  freeDeliveryOver: number;
  freeDeliveryCategoryId: string;
  freeDeliveryCategoryQty: number;
  deliveryProvinces: { name: string; fee: number }[];
  storeName: string;
  bank: { bank: string; accountName: string; accountNo: string; branch: string };
};

export async function getCheckoutConfig(): Promise<CheckoutConfig> {
  const s = await getPublicStoreSettings();
  return {
    deliveryFee: s.deliveryFee,
    freeDeliveryOver: s.freeDeliveryOver,
    freeDeliveryCategoryId: s.freeDeliveryCategoryId,
    freeDeliveryCategoryQty: s.freeDeliveryCategoryQty,
    deliveryProvinces: s.deliveryProvinces,
    storeName: s.storeName,
    bank: s.bank,
  };
}

export type WebOrderItem = { variantId: string; qty: number };

export type WebOrderPayload = {
  customer: string;
  customerPhone: string;
  secondaryPhone?: string;
  address: string;
  province?: string;
  email?: string;
  notes?: string;
  paymentMethod: "COD" | "BankTransfer";
  paymentSlipUrl?: string | null;
  password?: string; // optional — when set, a login account is created at order time
  items: WebOrderItem[];
};

/**
 * Place an order from the storefront. Prices and stock are re-read from the DB
 * (never trusted from the client). Mirrors the admin createOrder transaction:
 * customer upsert + stock reduction + order + items + status log.
 * Sales rows are intentionally NOT created here — admin marks the order Paid first.
 */
export async function createWebOrder(
  payload: WebOrderPayload
): Promise<{ ok: true; orderId: string; accountCreated?: boolean } | { ok: false; error: string }> {
  // Expected failures RETURN { ok:false, error } — Next.js masks thrown Error
  // messages from server actions in production, so a throw would show the
  // buyer a generic "an error occurred" instead of the real reason.
  if (!payload.items?.length) return { ok: false, error: "Your cart is empty." };
  if (!payload.customerPhone?.trim()) return { ok: false, error: "Phone number is required." };
  if (!payload.email?.trim()) return { ok: false, error: "Email is required." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email.trim())) return { ok: false, error: "Please enter a valid email address." };
  if (!payload.address?.trim()) return { ok: false, error: "Delivery address is required." };
  if (payload.paymentMethod === "BankTransfer" && !payload.paymentSlipUrl) {
    return { ok: false, error: "Please upload your bank transfer slip." };
  }

  // Order-spam guard: 5 orders / 10 min per phone.
  const spamKey = `weborder:${payload.customerPhone.trim()}`;
  if (!(await consumeRateLimit(spamKey, 5, 600)).allowed) {
    return { ok: false, error: "Too many orders from this number — please wait a few minutes and try again." };
  }

  // Return-customer gate — a restricted number can't order from the storefront.
  // Deliberately vague to the buyer (don't reveal the block reason publicly).
  if ((await checkRestricted(payload.customerPhone, payload.customer)).restricted) {
    return {
      ok: false,
      error: "We're unable to process an order for this number. Please contact us on WhatsApp for assistance.",
    };
  }

  // Account required: must be logged in, or supply a password to create one.
  const sessionCustomer = await getCurrentCustomer();
  if (!sessionCustomer && (!payload.password || payload.password.trim().length < 6)) {
    return { ok: false, error: "Please choose a password (at least 6 characters) to create your account, or log in." };
  }

  const pool = await getDb();
  const config = await getCheckoutConfig();

  // Server-side province check — the client validates too, but skips it in the
  // brief window before the config loads; without this an order could slip
  // through with the flat fee instead of the province fee.
  if (config.deliveryProvinces.length > 0 && !payload.province?.trim()) {
    return { ok: false, error: "Please select your province." };
  }

  const tx = new sql.Transaction(pool);

  try {
    await tx.begin();

    // 1) Re-read live price + stock for each variant; validate availability.
    const priced: Array<{ variantId: string; qty: number; price: number; name: string }> = [];
    let subtotal = 0;
    // Per-product qty + its free-delivery threshold (buy N of a product → free).
    const perProduct = new Map<string, { qty: number; threshold: number }>();
    // Running count of items from the free-delivery category (for the N-per-category rule).
    let freeCategoryQty = 0;

    for (const it of payload.items) {
      if (!it.qty || it.qty < 1) continue;
      const r = await new sql.Request(tx)
        .input("vid", UniqueIdentifier, it.variantId)
        .query(`
          SELECT COALESCE(dbo.fn_available_qty(v.Id), 0) AS Stock,
                 COALESCE(v.SellingPrice, p.SellingPrice) AS Price,
                 prod.Name AS ProductName,
                 prod.CategoryId AS CategoryId,
                 prod.FreeDeliveryQty AS FreeDeliveryQty,
                 sz.Name AS SizeName,
                 cl.Name AS ColorName
          FROM ProductVariants v
          JOIN Products prod ON prod.Id = v.ProductId
          JOIN Products p ON p.Id = v.ProductId
          LEFT JOIN Sizes sz ON sz.Id = v.SizeId
          LEFT JOIN Colors cl ON cl.Id = v.ColorId
          WHERE v.Id = @vid AND prod.IsActive = true
        `);
      const row = r.recordset[0];
      if (!row) throw new UserFacingError("An item in your cart is no longer available.");
      if (it.qty > row.Stock) {
        throw new UserFacingError(`Only ${row.Stock} left of "${row.ProductName}".`);
      }
      const price = Number(row.Price);
      subtotal += price * it.qty;
      if (config.freeDeliveryCategoryId && String(row.CategoryId) === config.freeDeliveryCategoryId) {
        freeCategoryQty += it.qty;
      }
      // Accumulate per-product qty + its own free-delivery threshold.
      {
        const key = String(row.ProductName);
        const e = perProduct.get(key) ?? { qty: 0, threshold: 0 };
        e.qty += it.qty;
        e.threshold = Math.max(e.threshold, Number(row.FreeDeliveryQty) || 0);
        perProduct.set(key, e);
      }
      const variant = [row.SizeName, row.ColorName].filter(Boolean).join(" / ");
      priced.push({ variantId: it.variantId, qty: it.qty, price, name: variant ? `${row.ProductName} (${variant})` : row.ProductName });
    }

    if (!priced.length) throw new UserFacingError("Your cart is empty.");

    // 2) Delivery fee — by chosen province (server-side; falls back to the flat fee).
    //    Free when the cart value clears the threshold OR enough items from the
    //    configured category are present (e.g. buy 3 shorts → free delivery).
    const province = payload.province?.trim() || null;
    const provinceFee = province
      ? config.deliveryProvinces.find((p) => p.name.toLowerCase() === province.toLowerCase())?.fee
      : undefined;
    const baseFee = provinceFee != null ? provinceFee : config.deliveryFee;
    const freeByValue = config.freeDeliveryOver > 0 && subtotal >= config.freeDeliveryOver;
    const freeByCategory =
      !!config.freeDeliveryCategoryId &&
      config.freeDeliveryCategoryQty > 0 &&
      freeCategoryQty >= config.freeDeliveryCategoryQty;
    // Per-product: free if ANY product's total qty reached its own threshold.
    const freeByPerProduct = [...perProduct.values()].some(
      (e) => e.threshold > 0 && e.qty >= e.threshold
    );
    const freeDelivery = freeByValue || freeByCategory || freeByPerProduct;
    const deliveryFee = freeDelivery ? 0 : baseFee;
    // When we give free delivery, the customer pays no delivery but WE still pay
    // the courier that baseFee — record it as a delivery cost (reduces profit).
    const deliveryCost = freeDelivery ? baseFee : 0;
    const total = subtotal + deliveryFee;

    // 3) Upsert customer by phone (auto-creates the customer record / account)
    const phone = payload.customerPhone.trim();
    const name = payload.customer?.trim() || `Customer ${phone}`;
    const address = payload.address.trim();
    const email = payload.email?.trim() || null;
    const wantsAccount = !sessionCustomer; // logged-out checkout always creates an account
    const newHash = wantsAccount ? await bcrypt.hash(payload.password!.trim(), 10) : null;
    let customerId: string;
    let accountReady = false; // set true when the customer can log in

    if (sessionCustomer) {
      // Logged in — link to that account and refresh saved details.
      customerId = sessionCustomer.Id;
      await new sql.Request(tx)
        .input("Id", UniqueIdentifier, customerId)
        .input("Name", NVarChar(200), name)
        .input("Address", NVarChar(500), address)
        .input("Email", NVarChar(200), email)
        .query(`UPDATE Customers SET Name=@Name, Address=@Address, Email=COALESCE(@Email, Email) WHERE Id=@Id`);
      accountReady = true;
    } else {
      const existing = await new sql.Request(tx)
        .input("Phone", NVarChar(50), phone)
        .query(`SELECT Id, PasswordHash FROM Customers WHERE Phone=@Phone LIMIT 1`);

      if (existing.recordset.length) {
        customerId = existing.recordset[0].Id;
        const hadAccount = !!existing.recordset[0].PasswordHash;
        // Only set a password if they don't already have an account
        const applyHash = !hadAccount && newHash ? newHash : null;
        await new sql.Request(tx)
          .input("Id", UniqueIdentifier, customerId)
          .input("Name", NVarChar(200), name)
          .input("Address", NVarChar(500), address)
          .input("Email", NVarChar(200), email)
          .input("Hash", NVarChar(200), applyHash)
          .query(`UPDATE Customers SET Name=@Name, Address=@Address,
                  Email=COALESCE(@Email, Email),
                  PasswordHash=COALESCE(@Hash, PasswordHash) WHERE Id=@Id`);
        accountReady = hadAccount || !!applyHash;
      } else {
        customerId = crypto.randomUUID();
        await new sql.Request(tx)
          .input("Id", UniqueIdentifier, customerId)
          .input("Name", NVarChar(200), name)
          .input("Phone", NVarChar(50), phone)
          .input("Address", NVarChar(500), address)
          .input("Email", NVarChar(200), email)
          .input("Hash", NVarChar(200), newHash)
          .query(`INSERT INTO Customers (Id, Name, Phone, Address, Email, PasswordHash)
                  VALUES (@Id, @Name, @Phone, @Address, @Email, @Hash)`);
        accountReady = !!newHash;
      }
    }

    // 4) Insert order header (PaymentStatus Pending; verified later by admin)
    const orderId = crypto.randomUUID();
    const now = new Date();
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, orderId)
      .input("Customer", NVarChar(200), name)
      .input("CustomerPhone", NVarChar(20), phone)
      .input("SecondaryPhone", NVarChar(20), payload.secondaryPhone?.trim() || null)
      .input("Address", NVarChar(300), address)
      .input("Province", NVarChar(50), province)
      .input("CustomerEmail", NVarChar(200), payload.email?.trim() || null)
      .input("Notes", NVarChar(500), payload.notes?.trim() || null)
      .input("CustomerId", UniqueIdentifier, customerId)
      .input("Source", NVarChar(20), "web")
      .input("PaymentMethod", NVarChar(30), payload.paymentMethod)
      .input("PaymentSlipUrl", NVarChar(500), payload.paymentSlipUrl || null)
      .input("PaymentStatus", NVarChar(20), "Pending")
      .input("OrderDate", sql.DateTime2(7), now)
      .input("Subtotal", Decimal(18, 2), subtotal)
      .input("ManualDiscount", Decimal(18, 2), 0)
      .input("Discount", Decimal(18, 2), 0)
      .input("DeliveryFee", Decimal(18, 2), deliveryFee)
      .input("DeliveryCost", Decimal(18, 2), deliveryCost)
      .input("Total", Decimal(18, 2), total)
      .query(`
        INSERT INTO Orders (Id, Customer, CustomerPhone, SecondaryPhone, Address, Province, CustomerEmail,
          Notes, CustomerId, Source, PaymentMethod, PaymentSlipUrl, PaymentStatus, OrderDate,
          Subtotal, ManualDiscount, Discount, DeliveryFee, DeliveryCost, Total)
        VALUES (@Id, @Customer, @CustomerPhone, @SecondaryPhone, @Address, @Province, @CustomerEmail,
          @Notes, @CustomerId, @Source, @PaymentMethod, @PaymentSlipUrl, @PaymentStatus, @OrderDate,
          @Subtotal, @ManualDiscount, @Discount, @DeliveryFee, @DeliveryCost, @Total)
      `);

    // 5) Items + stock reduction
    for (const it of priced) {
      await new sql.Request(tx)
        .input("Id", UniqueIdentifier, crypto.randomUUID())
        .input("OrderId", UniqueIdentifier, orderId)
        .input("VariantId", UniqueIdentifier, it.variantId)
        .input("Qty", Int, it.qty)
        .input("SellingPrice", Decimal(18, 2), it.price)
        .query(`INSERT INTO OrderItems (Id, OrderId, VariantId, Qty, SellingPrice)
                VALUES (@Id, @OrderId, @VariantId, @Qty, @SellingPrice)`);

      // Deduct OWN stock first, overflow to the blank — recording the split
      // against this order so admin cancel/edit/delete restores each pool
      // exactly. deduct_stock re-checks availability under a row lock (so two
      // simultaneous checkouts can't both take the last unit) and writes a
      // StockHistory 'order-sale' row per pool touched.
      const d = await new sql.Request(tx)
        .input("VariantId", UniqueIdentifier, it.variantId)
        .input("Qty", Int, it.qty)
        .input("RefId", UniqueIdentifier, orderId)
        .query(`SELECT dbo.deduct_stock(@VariantId, @Qty, @RefId, 'order', 'order-sale') AS "Ok"`);
      if (!d.recordset[0]?.Ok) {
        throw new UserFacingError(`"${it.name}" just sold out — please adjust your cart and try again.`);
      }
    }

    // 6) Status log
    await new sql.Request(tx)
      .input("Id", UniqueIdentifier, crypto.randomUUID())
      .input("OrderId", UniqueIdentifier, orderId)
      .input("OldStatus", NVarChar(50), null)
      .input("NewStatus", NVarChar(50), "Pending")
      .input("ChangedAt", sql.DateTime2(7), now)
      .query(`INSERT INTO OrderStatusLogs (Id, OrderId, OldStatus, NewStatus, ChangedAt)
              VALUES (@Id, @OrderId, @OldStatus, @NewStatus, @ChangedAt)`);

    await tx.commit();

    const itemLines = priced.map((it) => ({ name: it.name, qty: it.qty, price: it.price }));

    await sendOrderNotification({
      subject: `New web order — ${name}`,
      heading: "New Website Order",
      lines: [
        `Customer: ${name}`,
        `Phone: ${phone}`,
        `Delivery: ${address}`,
        `Payment: ${payload.paymentMethod}`,
        `Total: Rs ${total.toFixed(2)}`,
      ],
      items: itemLines,
      adminPath: "/web-orders",
    });

    if (email) {
      // Welcome the customer when this checkout just created their account.
      if (accountReady && wantsAccount) {
        await sendCustomerWelcome({ to: email, customerName: name });
      }
      await sendCustomerOrderConfirmation({
        to: email,
        customerName: name,
        subject: `Order confirmed — ${config.storeName}`,
        heading: "Thanks for your order!",
        lines: [
          `Delivery address: ${address}`,
          `Payment method: ${payload.paymentMethod}`,
          `Delivery fee: Rs ${deliveryFee.toFixed(2)}`,
        ],
        items: itemLines,
        total,
      });
    }

    // Auto-sign-in when an account was just created (so they land logged in)
    if (accountReady && wantsAccount) {
      try { await setSessionCookie(customerId); } catch { /* non-fatal */ }
    }

    return { ok: true, orderId, accountCreated: accountReady && wantsAccount };
  } catch (err) {
    try { await tx.rollback(); } catch {}
    const msg = userErrorMessage(err);
    if (msg) return { ok: false, error: msg };
    throw err; // real bugs stay loud (and get masked — that's fine for bugs)
  }
}
