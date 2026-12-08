/*
 * WhatsApp inbox labels — a fixed, shared set used by both the server actions and
 * the inbox UI. Keys are stored in wa_conversations.labels (a jsonb string[]).
 * Keep the colour classes as literal strings so Tailwind's JIT keeps them.
 */

export type WaLabel = {
  key: string;
  name: string;
  chip: string; // chip background + text (light + dark)
  dot: string; // small solid dot colour for the list row
};

export const WA_LABELS: WaLabel[] = [
  { key: "new", name: "New", chip: "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300", dot: "bg-blue-500" },
  { key: "ordered", name: "Ordered", chip: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300", dot: "bg-green-500" },
  { key: "pending-pay", name: "Pending Payment", chip: "bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300", dot: "bg-amber-500" },
  { key: "paid", name: "Paid", chip: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300", dot: "bg-emerald-500" },
  { key: "shipped", name: "Shipped", chip: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300", dot: "bg-indigo-500" },
  { key: "followup", name: "Follow-up", chip: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300", dot: "bg-orange-500" },
  { key: "vip", name: "VIP", chip: "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300", dot: "bg-purple-500" },
  { key: "problem", name: "Problem", chip: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300", dot: "bg-red-500" },
];

export const WA_LABEL_KEYS = WA_LABELS.map((l) => l.key);
const BY_KEY = new Map(WA_LABELS.map((l) => [l.key, l]));
export const waLabel = (key: string): WaLabel | undefined => BY_KEY.get(key);

/** Keep only valid, de-duplicated label keys (defends the DB from junk input). */
export function sanitizeLabels(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  return [...new Set(keys.filter((k): k is string => typeof k === "string" && BY_KEY.has(k)))];
}
