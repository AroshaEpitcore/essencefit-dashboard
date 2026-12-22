"use client";

import { useEffect, useState, useCallback } from "react";
import toast, { Toaster } from "react-hot-toast";
import {
  UserX, Search, X, Phone, ShoppingBag, Ban, ShieldCheck, Plus, Trash2,
  AlertTriangle, StickyNote, Clock, PackageX,
} from "lucide-react";
import { formatPhone, cleanPhoneInput } from "@/lib/phoneMask";
import {
  listReturnCustomersAction,
  getReturnCustomerAction,
  setRestrictedAction,
  updateNotesAction,
  deleteReturnCustomerAction,
  addReturnCustomerAction,
} from "./actions";

const money = (n: number) => `Rs ${Number(n || 0).toLocaleString("en-LK")}`;

export default function ReturnCustomersPage() {
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [restrictedOnly, setRestrictedOnly] = useState(false);
  const [loading, setLoading] = useState(false);

  // Drawer
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  // Add modal
  const [addOpen, setAddOpen] = useState(false);
  const [addPhone, setAddPhone] = useState("");
  const [addName, setAddName] = useState("");
  const [addReason, setAddReason] = useState("");
  const [addRestrict, setAddRestrict] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await listReturnCustomersAction({ search: debounced, restrictedOnly, limit: 100 });
      setRows(data.rows);
      setTotal(data.total);
    } catch {
      toast.error("Failed to load return customers");
    } finally {
      setLoading(false);
    }
  }, [debounced, restrictedOnly]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 400);
    return () => clearTimeout(t);
  }, [search]);

  async function openDrawer(id: string) {
    try {
      const d = await getReturnCustomerAction(id);
      if (!d) return toast.error("Not found");
      setDetail(d);
      setNotes(d.customer.notes || "");
      setReason(d.customer.reason || "");
      setOpen(true);
    } catch {
      toast.error("Failed to load details");
    }
  }

  async function refreshDrawer() {
    if (!detail) return;
    const d = await getReturnCustomerAction(detail.customer.id);
    if (d) setDetail(d);
  }

  async function toggleRestrict() {
    if (!detail) return;
    const next = !detail.customer.isRestricted;
    if (next && !reason.trim() && !detail.customer.reason) {
      toast.error("Add a reason before restricting");
      return;
    }
    setBusy(true);
    try {
      await setRestrictedAction(detail.customer.id, next, reason.trim() || null);
      toast.success(next ? "Customer restricted" : "Restriction removed");
      await refreshDrawer();
      await load();
    } catch {
      toast.error("Failed to update restriction");
    } finally {
      setBusy(false);
    }
  }

  async function saveNotes() {
    if (!detail) return;
    setBusy(true);
    try {
      await updateNotesAction(detail.customer.id, notes.trim() || null);
      toast.success("Notes saved");
      await refreshDrawer();
    } catch {
      toast.error("Failed to save notes");
    } finally {
      setBusy(false);
    }
  }

  async function removeCustomer() {
    if (!detail) return;
    if (!confirm("Remove this customer from the return list? (Their orders are kept.)")) return;
    setBusy(true);
    try {
      await deleteReturnCustomerAction(detail.customer.id);
      toast.success("Removed from return list");
      setOpen(false);
      setDetail(null);
      await load();
    } catch {
      toast.error("Failed to remove");
    } finally {
      setBusy(false);
    }
  }

  async function addCustomer() {
    if (!addPhone.trim()) return toast.error("Phone is required");
    setBusy(true);
    try {
      const res = await addReturnCustomerAction({
        phone: addPhone.trim(),
        name: addName.trim() || null,
        reason: addReason.trim() || null,
        restrict: addRestrict,
      });
      if (!res.ok) return toast.error(res.error);
      toast.success("Saved");
      setAddOpen(false);
      setAddPhone(""); setAddName(""); setAddReason(""); setAddRestrict(true);
      await load();
    } catch {
      toast.error("Failed to add");
    } finally {
      setBusy(false);
    }
  }

  const eventLabel: Record<string, string> = {
    returned: "Parcel returned (RTO)",
    cancel: "Canceled after dispatch",
    delete: "Dispatched order deleted",
    manual: "Added manually",
    restricted: "Restricted by admin",
    unrestricted: "Restriction removed",
  };

  return (
    <div className="text-gray-900 dark:text-white relative">
      <Toaster position="top-right" />

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div className="flex items-center gap-3">
          <div className="bg-primary/20 p-3 rounded-lg">
            <UserX className="w-6 h-6 text-primary" />
          </div>
          <div>
            <h1 className="text-xl font-bold">Return Customers (RTO)</h1>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {loading ? "Loading..." : `${total} customer${total !== 1 ? "s" : ""} with returned parcels`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={restrictedOnly}
              onChange={(e) => setRestrictedOnly(e.target.checked)}
              className="w-4 h-4 accent-primary"
            />
            Restricted only
          </label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="Search name or phone..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-10 pr-4 py-3 rounded-lg border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all w-72"
            />
          </div>
          <button
            onClick={() => setAddOpen(true)}
            className="bg-primary hover:bg-primary/90 text-white px-4 py-3 rounded-lg flex items-center gap-2 font-semibold whitespace-nowrap"
          >
            <Plus className="w-4 h-4" /> Add
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-gray-800/50 backdrop-blur-sm border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden shadow-sm">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-gray-100 dark:bg-gray-700/50">
                <tr>
                  <th className="text-left p-4 font-semibold text-gray-700 dark:text-gray-300">Name</th>
                  <th className="text-left p-4 font-semibold text-gray-700 dark:text-gray-300">Phone</th>
                  <th className="text-center p-4 font-semibold text-gray-700 dark:text-gray-300">Returned</th>
                  <th className="text-center p-4 font-semibold text-gray-700 dark:text-gray-300">Est. Loss</th>
                  <th className="text-left p-4 font-semibold text-gray-700 dark:text-gray-300">Reason</th>
                  <th className="text-center p-4 font-semibold text-gray-700 dark:text-gray-300">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-12 text-gray-500 dark:text-gray-400">
                      <PackageX className="w-12 h-12 mx-auto mb-3 opacity-50" />
                      <p>{search ? "No matches" : "No return customers yet"}</p>
                    </td>
                  </tr>
                ) : (
                  rows.map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => openDrawer(c.id)}
                      className="border-t border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700/30 cursor-pointer transition-colors"
                    >
                      <td className="p-4 font-medium">{c.name || "—"}</td>
                      <td className="p-4 text-gray-600 dark:text-gray-400">{c.phone ? formatPhone(c.phone) : "—"}</td>
                      <td className="p-4 text-center">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400 text-xs font-medium">
                          {c.returnedCount}
                        </span>
                      </td>
                      <td className="p-4 text-center font-semibold text-red-600 dark:text-red-400">
                        {c.totalLoss ? money(c.totalLoss) : "—"}
                      </td>
                      <td className="p-4 text-gray-600 dark:text-gray-400 max-w-xs truncate">{c.reason || "—"}</td>
                      <td className="p-4 text-center">
                        {c.isRestricted ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400 text-xs font-semibold">
                            <Ban className="w-3 h-3" /> Restricted
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-400 text-xs font-medium">
                            Allowed
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add modal */}
      {addOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setAddOpen(false)}>
          <div className="w-full max-w-md bg-white dark:bg-gray-900 rounded-xl shadow-2xl p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold flex items-center gap-2"><UserX className="w-5 h-5 text-primary" /> Add Return Customer</h2>
              <button onClick={() => setAddOpen(false)} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full"><X className="w-5 h-5" /></button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Phone *</label>
                <input value={formatPhone(addPhone)} onChange={(e) => setAddPhone(cleanPhoneInput(e.target.value))} placeholder="0XX XXX XXXX"
                  className="w-full bg-gray-50 dark:bg-gray-800/50 border border-gray-300 dark:border-gray-700 rounded-lg px-4 py-3" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Name</label>
                <input value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="Customer name"
                  className="w-full bg-gray-50 dark:bg-gray-800/50 border border-gray-300 dark:border-gray-700 rounded-lg px-4 py-3" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Reason</label>
                <input value={addReason} onChange={(e) => setAddReason(e.target.value)} placeholder="e.g. Refused 2 parcels"
                  className="w-full bg-gray-50 dark:bg-gray-800/50 border border-gray-300 dark:border-gray-700 rounded-lg px-4 py-3" />
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <input type="checkbox" checked={addRestrict} onChange={(e) => setAddRestrict(e.target.checked)} className="w-4 h-4 accent-primary" />
                Restrict immediately (block from ordering)
              </label>
              <button disabled={busy} onClick={addCustomer}
                className="w-full bg-primary hover:bg-primary/90 text-white py-3 rounded-lg font-semibold disabled:opacity-60">
                {busy ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Drawer */}
      {open && detail && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex justify-end" onClick={() => setOpen(false)}>
          <div className="w-full max-w-lg bg-white dark:bg-gray-900 h-full flex flex-col shadow-2xl overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-center justify-between p-6 border-b border-gray-200 dark:border-gray-700">
              <div>
                <h2 className="text-2xl font-bold flex items-center gap-2">{detail.customer.name || "Customer"}</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-1 mt-1">
                  <Phone className="w-4 h-4" /> {detail.customer.phone ? formatPhone(detail.customer.phone) : "—"}
                </p>
              </div>
              <button onClick={() => setOpen(false)} className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full"><X className="w-5 h-5" /></button>
            </div>

            <div className="flex-1 p-6 space-y-6">
              {/* Stat tiles */}
              <div className="grid grid-cols-3 gap-3">
                <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl p-4 text-center">
                  <div className="text-2xl font-bold text-orange-600 dark:text-orange-400">{detail.customer.returnedCount}</div>
                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">Returned</div>
                </div>
                <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl p-4 text-center">
                  <div className="text-2xl font-bold text-red-600 dark:text-red-400">{money(detail.customer.totalLoss)}</div>
                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">Est. loss</div>
                </div>
                <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl p-4 text-center">
                  <div className="text-2xl font-bold">{detail.orders.length}</div>
                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">Total orders</div>
                </div>
              </div>

              {/* Restriction control */}
              <div className={`border rounded-xl p-5 ${detail.customer.isRestricted ? "border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20" : "border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50"}`}>
                <div className="flex items-center gap-2 mb-3">
                  {detail.customer.isRestricted
                    ? <Ban className="w-5 h-5 text-red-600 dark:text-red-400" />
                    : <ShieldCheck className="w-5 h-5 text-green-600 dark:text-green-400" />}
                  <h3 className="font-semibold">
                    {detail.customer.isRestricted ? "Restricted — cannot place orders" : "Allowed to order"}
                  </h3>
                </div>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Reason (shown when an order is blocked)"
                  className="w-full bg-white dark:bg-gray-900/50 border border-gray-300 dark:border-gray-700 rounded-lg px-4 py-3 mb-3 text-sm"
                />
                <button
                  disabled={busy}
                  onClick={toggleRestrict}
                  className={`w-full py-3 rounded-lg font-semibold text-white disabled:opacity-60 flex items-center justify-center gap-2 ${
                    detail.customer.isRestricted ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"
                  }`}
                >
                  {detail.customer.isRestricted ? <><ShieldCheck className="w-4 h-4" /> Remove restriction</> : <><Ban className="w-4 h-4" /> Restrict customer</>}
                </button>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 flex items-start gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  A returned parcel only flags a customer. Blocking is always your decision.
                </p>
              </div>

              {/* Notes */}
              <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl p-5">
                <h3 className="font-semibold mb-3 flex items-center gap-2"><StickyNote className="w-5 h-5 text-primary" /> Admin notes</h3>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  placeholder="Internal notes about this customer"
                  className="w-full bg-white dark:bg-gray-900/50 border border-gray-300 dark:border-gray-700 rounded-lg px-4 py-3 text-sm resize-none"
                />
                <button disabled={busy} onClick={saveNotes}
                  className="mt-3 bg-primary hover:bg-primary/90 text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-60">
                  Save notes
                </button>
              </div>

              {/* Return events */}
              <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl p-5">
                <h3 className="font-semibold mb-3 flex items-center gap-2"><Clock className="w-5 h-5 text-primary" /> Return history</h3>
                {detail.events.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400">No events.</p>
                ) : (
                  <div className="space-y-2">
                    {detail.events.map((ev: any) => (
                      <div key={ev.id} className="flex items-start justify-between border border-gray-200 dark:border-gray-700 rounded-lg p-3 text-sm">
                        <div>
                          <div className="font-medium">{eventLabel[ev.event] || ev.event}</div>
                          {ev.reason && <div className="text-gray-500 dark:text-gray-400">{ev.reason}</div>}
                          {ev.orderId && <div className="text-xs text-gray-400 font-mono">Order {String(ev.orderId).slice(0, 8).toUpperCase()}</div>}
                          <div className="text-xs text-gray-400">{new Date(ev.createdAt).toLocaleString()}</div>
                        </div>
                        {ev.loss > 0 && <div className="text-red-600 dark:text-red-400 font-semibold whitespace-nowrap">{money(ev.loss)}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Order history */}
              <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl p-5">
                <h3 className="font-semibold mb-3 flex items-center gap-2"><ShoppingBag className="w-5 h-5 text-primary" /> All orders</h3>
                {detail.orders.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400">No orders found for this number.</p>
                ) : (
                  <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-gray-100 dark:bg-gray-800">
                        <tr>
                          <th className="p-3 text-left font-medium">Date</th>
                          <th className="p-3 text-center font-medium">Payment</th>
                          <th className="p-3 text-center font-medium">Delivery</th>
                          <th className="p-3 text-right font-medium">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.orders.map((o: any) => (
                          <tr key={o.id} className="border-t border-gray-200 dark:border-gray-700">
                            <td className="p-3 text-gray-600 dark:text-gray-400">{new Date(o.orderDate).toLocaleDateString()}</td>
                            <td className="p-3 text-center">{o.paymentStatus}</td>
                            <td className="p-3 text-center">
                              <span className={o.deliveryStatus === "Returned" ? "text-red-600 dark:text-red-400 font-semibold" : ""}>
                                {o.deliveryStatus || "—"}
                              </span>
                            </td>
                            <td className="p-3 text-right font-semibold">{money(o.total)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Remove */}
              <button disabled={busy} onClick={removeCustomer}
                className="w-full border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 py-3 rounded-lg font-medium flex items-center justify-center gap-2 disabled:opacity-60">
                <Trash2 className="w-4 h-4" /> Remove from return list
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
