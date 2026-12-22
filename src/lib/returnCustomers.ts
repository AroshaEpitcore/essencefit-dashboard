import { getDb } from "@/lib/db";
import sql from "@/lib/sqlShim";
import { normalizePhone } from "@/lib/phoneMask";

/*
 * Customer Return Management — the single source of truth for who is a "return
 * customer" and who is blocked from ordering.
 *
 * Identity: everything is keyed by phone_norm — the canonical 9-digit phone key
 * (normalizePhone). The SAME key is derivable in SQL as the last 9 digits of the
 * digits-only phone: right(regexp_replace(phone,'[^0-9]','','g'), 9). That lets
 * us match a return customer against orders/customers rows no matter which
 * format (local 0-prefixed, bare, +94, or a WhatsApp id) the number was saved
 * in — so one person is never treated as several.
 *
 * Rules (see the migration header):
 *   - flagReturnCustomer() only ADDS to the list / bumps the counter. It never
 *     sets is_restricted. A canceled/deleted order flags; it does not block.
 *   - A customer is blocked ONLY when an admin sets is_restricted via
 *     setRestricted() / manualAddReturnCustomer({ restrict: true }).
 *   - checkRestricted() is the gate every order channel calls.
 *
 * This lib is auth-free (pure data) so it can run from customer-facing flows
 * (web checkout, the WhatsApp bot) as well as admin actions. The admin page's
 * server actions enforce requireAdmin() before calling the admin mutators.
 */

export type ReturnCustomer = {
  id: string;
  phoneNorm: string;
  phone: string | null;
  name: string | null;
  isRestricted: boolean;
  reason: string | null;
  notes: string | null;
  returnedCount: number;
  totalLoss: number;
  source: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ReturnCustomerEvent = {
  id: string;
  event: string;
  reason: string | null;
  orderId: string | null;
  loss: number;
  createdAt: string;
};

export type ReturnOrder = {
  id: string;
  orderDate: string;
  total: number;
  paymentStatus: string | null;
  deliveryStatus: string | null;
  source: string | null;
};

// SQL expression that reduces any stored phone to the same 9-digit key as
// normalizePhone() — used to join return customers to orders/customers.
const NORM_SQL = (col: string) => `right(regexp_replace(COALESCE(${col},''), '[^0-9]', '', 'g'), 9)`;

function mapRow(r: Record<string, unknown>): ReturnCustomer {
  return {
    id: r.id as string,
    phoneNorm: r.phone_norm as string,
    phone: (r.phone as string) ?? null,
    name: (r.name as string) ?? null,
    isRestricted: !!r.is_restricted,
    reason: (r.reason as string) ?? null,
    notes: (r.notes as string) ?? null,
    returnedCount: Number(r.returned_count ?? 0),
    totalLoss: Number(r.total_loss ?? 0),
    source: (r.source as string) ?? null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/**
 * The gate. Returns whether an order for this phone/name must be blocked, and
 * the reason to show. Phone is the primary key; name is only a fallback when
 * there is no usable phone (a weak identifier — we never block a good customer
 * just because they share a name with a restricted one).
 */
export async function checkRestricted(
  phone?: string | null,
  name?: string | null
): Promise<{ restricted: boolean; reason: string | null; name: string | null }> {
  const key = normalizePhone(phone);
  const db = await getDb();

  if (key) {
    const res = await db
      .request()
      .input("k", sql.NVarChar, key)
      .queryRaw(
        `SELECT name, reason FROM return_customers
         WHERE phone_norm = @k AND is_restricted = true LIMIT 1`
      );
    const row = res.recordset[0];
    if (row) return { restricted: true, reason: (row.reason as string) ?? null, name: (row.name as string) ?? null };
    // Phone is known and NOT restricted → explicitly allowed. Do not fall back
    // to a name match (would risk blocking a different person, same name).
    return { restricted: false, reason: null, name: null };
  }

  const nm = (name ?? "").trim();
  if (nm) {
    const res = await db
      .request()
      .input("n", sql.NVarChar, nm)
      .queryRaw(
        `SELECT name, reason FROM return_customers
         WHERE is_restricted = true AND lower(name) = lower(@n) LIMIT 1`
      );
    const row = res.recordset[0];
    if (row) return { restricted: true, reason: (row.reason as string) ?? null, name: (row.name as string) ?? null };
  }

  return { restricted: false, reason: null, name: null };
}

/**
 * Record that a customer's dispatched parcel came back (RTO), via delivery status
 * 'Returned' or a dispatched order being canceled/deleted. Upserts by phone key,
 * bumps returned_count, adds the estimated loss, and writes an audit event.
 * NEVER sets is_restricted — flagging ≠ blocking. No-op (returns null) when
 * there's no usable phone to key on.
 *
 * Idempotency: if orderId is given and that order already has a 'returned' event,
 * we skip — so re-setting delivery status to 'Returned' can't double-count one
 * parcel's loss.
 */
export async function flagReturnCustomer(opts: {
  phone?: string | null;
  name?: string | null;
  source: "returned" | "cancel" | "delete";
  reason?: string | null;
  orderId?: string | null;
  loss?: number | null;
}): Promise<string | null> {
  const key = normalizePhone(opts.phone);
  if (!key) return null;
  const db = await getDb();
  const loss = Number(opts.loss ?? 0) || 0;

  if (opts.orderId) {
    const dup = await db
      .request()
      .input("oid", sql.UniqueIdentifier, opts.orderId)
      .queryRaw(
        `SELECT 1 FROM return_customer_events
         WHERE order_id = @oid AND event IN ('returned','cancel','delete') LIMIT 1`
      );
    if (dup.recordset[0]) return null; // already counted this parcel
  }

  const up = await db
    .request()
    .input("k", sql.NVarChar, key)
    .input("phone", sql.NVarChar, opts.phone ?? null)
    .input("name", sql.NVarChar, opts.name ?? null)
    .input("reason", sql.NVarChar, opts.reason ?? null)
    .input("source", sql.NVarChar, opts.source)
    .input("loss", sql.Decimal, loss)
    .queryRaw(
      `INSERT INTO return_customers (phone_norm, phone, name, reason, source, returned_count, total_loss)
       VALUES (@k, @phone, @name, @reason, @source, 1, @loss)
       ON CONFLICT (phone_norm) DO UPDATE SET
         returned_count = return_customers.returned_count + 1,
         total_loss = return_customers.total_loss + @loss,
         phone  = COALESCE(EXCLUDED.phone, return_customers.phone),
         name   = COALESCE(EXCLUDED.name, return_customers.name),
         reason = COALESCE(EXCLUDED.reason, return_customers.reason),
         updated_at = now()
       RETURNING id`
    );
  const id = up.recordset[0]?.id as string | undefined;
  if (!id) return null;

  await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .input("event", sql.NVarChar, opts.source)
    .input("reason", sql.NVarChar, opts.reason ?? null)
    .input("orderId", sql.UniqueIdentifier, opts.orderId ?? null)
    .input("loss", sql.Decimal, loss)
    .queryRaw(
      `INSERT INTO return_customer_events (return_customer_id, event, reason, order_id, loss)
       VALUES (@id, @event, @reason, @orderId, @loss)`
    );
  return id;
}

/* ---------- Admin mutators (callers enforce requireAdmin) ---------- */

export async function setRestricted(id: string, restrict: boolean, reason?: string | null): Promise<void> {
  const db = await getDb();
  await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .input("r", sql.Bit, restrict)
    .input("reason", sql.NVarChar, reason ?? null)
    .queryRaw(
      `UPDATE return_customers
       SET is_restricted = @r,
           reason = COALESCE(@reason, reason),
           updated_at = now()
       WHERE id = @id`
    );
  await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .input("event", sql.NVarChar, restrict ? "restricted" : "unrestricted")
    .input("reason", sql.NVarChar, reason ?? null)
    .queryRaw(
      `INSERT INTO return_customer_events (return_customer_id, event, reason)
       VALUES (@id, @event, @reason)`
    );

  // Unrestricting auto-resumes the WhatsApp bot: a restricted customer who tried
  // to order was paused into manual mode (see waAgent). Un-pause any conversation
  // whose number matches this customer so the bot serves them again. Matches on
  // the 9-digit key so wa_id (94…) and the stored phone line up.
  if (!restrict) {
    await db
      .request()
      .input("id", sql.UniqueIdentifier, id)
      .queryRaw(
        `UPDATE wa_conversations SET paused = false, updated_at = now()
         WHERE ${NORM_SQL("wa_id")} = (SELECT phone_norm FROM return_customers WHERE id = @id)`
      );
  }
}

export async function updateReturnNotes(id: string, notes: string | null): Promise<void> {
  const db = await getDb();
  await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .input("n", sql.NVarChar, notes ?? null)
    .queryRaw(`UPDATE return_customers SET notes = @n, updated_at = now() WHERE id = @id`);
}

export async function deleteReturnCustomer(id: string): Promise<void> {
  const db = await getDb();
  await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .queryRaw(`DELETE FROM return_customers WHERE id = @id`); // events cascade
}

/** Admin manual add / update. Can set the restriction straight away. */
export async function manualAddReturnCustomer(opts: {
  phone: string;
  name?: string | null;
  reason?: string | null;
  restrict?: boolean;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const key = normalizePhone(opts.phone);
  if (!key) return { ok: false, error: "A valid phone number is required." };
  const db = await getDb();
  const restrict = !!opts.restrict;

  const up = await db
    .request()
    .input("k", sql.NVarChar, key)
    .input("phone", sql.NVarChar, opts.phone)
    .input("name", sql.NVarChar, opts.name ?? null)
    .input("reason", sql.NVarChar, opts.reason ?? null)
    .input("r", sql.Bit, restrict)
    .queryRaw(
      `INSERT INTO return_customers (phone_norm, phone, name, reason, source, is_restricted)
       VALUES (@k, @phone, @name, @reason, 'manual', @r)
       ON CONFLICT (phone_norm) DO UPDATE SET
         phone  = COALESCE(EXCLUDED.phone, return_customers.phone),
         name   = COALESCE(EXCLUDED.name, return_customers.name),
         reason = COALESCE(EXCLUDED.reason, return_customers.reason),
         is_restricted = EXCLUDED.is_restricted,
         updated_at = now()
       RETURNING id`
    );
  const id = up.recordset[0]?.id as string;

  await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .input("event", sql.NVarChar, restrict ? "restricted" : "manual")
    .input("reason", sql.NVarChar, opts.reason ?? null)
    .queryRaw(
      `INSERT INTO return_customer_events (return_customer_id, event, reason)
       VALUES (@id, @event, @reason)`
    );
  return { ok: true, id };
}

/* ---------- Reads ---------- */

export type CustomerSummary = {
  orderCount: number;
  lastOrderDate: string | null;
  totalSpent: number;
  returnedCount: number;
  isRestricted: boolean;
};

/**
 * Lightweight "who is this customer" summary keyed by phone (or a WhatsApp id) —
 * order count / last order / total spent from `orders`, plus return flags from
 * `return_customers`. Used by the WhatsApp inbox header. Matches on the 9-digit
 * key so a local/+94/WhatsApp-id number all resolve to one person. Fails soft.
 */
export async function getCustomerSummary(phone?: string | null): Promise<CustomerSummary> {
  const empty: CustomerSummary = {
    orderCount: 0, lastOrderDate: null, totalSpent: 0, returnedCount: 0, isRestricted: false,
  };
  const key = normalizePhone(phone);
  if (!key) return empty;
  try {
    const db = await getDb();
    const [ord, rc] = await Promise.all([
      db.request().input("k", sql.NVarChar, key).queryRaw(
        `SELECT COUNT(*)::int AS cnt, MAX(orderdate) AS last_date, COALESCE(SUM(total), 0) AS spent
         FROM orders WHERE ${NORM_SQL("customerphone")} = @k`
      ),
      db.request().input("k", sql.NVarChar, key).queryRaw(
        `SELECT returned_count, is_restricted FROM return_customers WHERE phone_norm = @k LIMIT 1`
      ),
    ]);
    const o = ord.recordset[0] ?? {};
    const r = rc.recordset[0] ?? {};
    return {
      orderCount: Number(o.cnt ?? 0),
      lastOrderDate: o.last_date ? String(o.last_date) : null,
      totalSpent: Number(o.spent ?? 0),
      returnedCount: Number(r.returned_count ?? 0),
      isRestricted: !!r.is_restricted,
    };
  } catch (err) {
    console.error("[returnCustomers] getCustomerSummary failed:", err);
    return empty;
  }
}

export async function listReturnCustomers(opts?: {
  search?: string;
  limit?: number;
  offset?: number;
  restrictedOnly?: boolean;
}): Promise<{ rows: ReturnCustomer[]; total: number }> {
  const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
  const offset = Math.max(opts?.offset ?? 0, 0);
  const search = (opts?.search ?? "").trim();
  const db = await getDb();

  const conds: string[] = [];
  if (opts?.restrictedOnly) conds.push("is_restricted = true");
  if (search) conds.push("(name ILIKE @like OR phone ILIKE @like OR phone_norm ILIKE @like)");
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

  const listReq = db.request().input("limit", sql.Int, limit).input("offset", sql.Int, offset);
  if (search) listReq.input("like", sql.NVarChar, `%${search}%`);
  const res = await listReq.queryRaw(
    `SELECT * FROM return_customers
     ${where}
     ORDER BY is_restricted DESC, updated_at DESC
     LIMIT @limit OFFSET @offset`
  );

  const countReq = db.request();
  if (search) countReq.input("like", sql.NVarChar, `%${search}%`);
  const count = await countReq.queryRaw(`SELECT COUNT(*)::int AS total FROM return_customers ${where}`);

  return {
    rows: (res.recordset ?? []).map(mapRow),
    total: Number(count.recordset[0]?.total ?? 0),
  };
}

export async function getReturnCustomer(id: string): Promise<{
  customer: ReturnCustomer;
  events: ReturnCustomerEvent[];
  orders: ReturnOrder[];
} | null> {
  const db = await getDb();
  const res = await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .queryRaw(`SELECT * FROM return_customers WHERE id = @id LIMIT 1`);
  const row = res.recordset[0];
  if (!row) return null;
  const customer = mapRow(row);

  const ev = await db
    .request()
    .input("id", sql.UniqueIdentifier, id)
    .queryRaw(
      `SELECT id, event, reason, order_id, loss, created_at
       FROM return_customer_events
       WHERE return_customer_id = @id
       ORDER BY created_at DESC`
    );
  const events: ReturnCustomerEvent[] = (ev.recordset ?? []).map((r) => ({
    id: r.id as string,
    event: r.event as string,
    reason: (r.reason as string) ?? null,
    orderId: (r.order_id as string) ?? null,
    loss: Number(r.loss ?? 0),
    createdAt: String(r.created_at),
  }));

  // Every order for this phone key, across all channels (orders.customerphone is
  // normalized the same way as phone_norm).
  const ord = await db
    .request()
    .input("k", sql.NVarChar, customer.phoneNorm)
    .queryRaw(
      `SELECT id, orderdate, total, paymentstatus, deliverystatus, source
       FROM orders
       WHERE ${NORM_SQL("customerphone")} = @k
       ORDER BY orderdate DESC
       LIMIT 100`
    );
  const orders: ReturnOrder[] = (ord.recordset ?? []).map((r) => ({
    id: r.id as string,
    orderDate: String(r.orderdate),
    total: Number(r.total ?? 0),
    paymentStatus: (r.paymentstatus as string) ?? null,
    deliveryStatus: (r.deliverystatus as string) ?? null,
    source: (r.source as string) ?? null,
  }));

  return { customer, events, orders };
}
