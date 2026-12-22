"use server";

import { requireAdmin } from "@/lib/adminAuth";
import {
  listReturnCustomers,
  getReturnCustomer,
  setRestricted,
  updateReturnNotes,
  deleteReturnCustomer,
  manualAddReturnCustomer,
  type ReturnCustomer,
} from "@/lib/returnCustomers";

/* Admin server actions for the Returned-Order (RTO) Customer page. Every action
   enforces requireAdmin first; the data work lives in @/lib/returnCustomers so
   the same logic is reused by the order-creation gates. */

export async function listReturnCustomersAction(opts?: {
  search?: string;
  limit?: number;
  offset?: number;
  restrictedOnly?: boolean;
}): Promise<{ rows: ReturnCustomer[]; total: number }> {
  await requireAdmin();
  return listReturnCustomers(opts);
}

export async function getReturnCustomerAction(id: string) {
  await requireAdmin();
  return getReturnCustomer(id);
}

export async function setRestrictedAction(id: string, restrict: boolean, reason?: string | null) {
  await requireAdmin();
  await setRestricted(id, restrict, reason ?? null);
  return { ok: true as const };
}

export async function updateNotesAction(id: string, notes: string | null) {
  await requireAdmin();
  await updateReturnNotes(id, notes);
  return { ok: true as const };
}

export async function deleteReturnCustomerAction(id: string) {
  await requireAdmin();
  await deleteReturnCustomer(id);
  return { ok: true as const };
}

export async function addReturnCustomerAction(opts: {
  phone: string;
  name?: string | null;
  reason?: string | null;
  restrict?: boolean;
}) {
  await requireAdmin();
  return manualAddReturnCustomer(opts);
}
