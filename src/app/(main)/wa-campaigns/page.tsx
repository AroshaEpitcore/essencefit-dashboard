"use client";

import { useEffect, useState } from "react";
import toast, { Toaster } from "react-hot-toast";
import { Megaphone, Plus, Trash2, RefreshCw, CheckCircle2, Clock } from "lucide-react";
import {
  getWaCampaignData,
  addWaCampaign,
  deleteWaCampaign,
} from "./actions";
import type { WaCampaign } from "@/lib/waCampaigns";

// Local YYYY-MM-DD (the owner's browser is in Sri Lanka time, matching the bot).
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export default function WaCampaignsPage() {
  const [campaigns, setCampaigns] = useState<WaCampaign[]>([]);
  const [products, setProducts] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [product, setProduct] = useState("");
  const today = ymd(new Date());
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState(today);
  const [note, setNote] = useState("");
  const [preset, setPreset] = useState<"today" | "week" | "custom">("today");

  async function load() {
    setLoading(true);
    try {
      const d = await getWaCampaignData();
      setCampaigns(d.campaigns);
      setProducts(d.products);
      if (!product && d.products[0]) setProduct(d.products[0]);
    } catch {
      toast.error("Failed to load");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyPreset(p: "today" | "week" | "custom") {
    setPreset(p);
    const now = new Date();
    if (p === "today") {
      setStartsOn(ymd(now));
      setEndsOn(ymd(now));
    } else if (p === "week") {
      setStartsOn(ymd(now));
      setEndsOn(ymd(addDays(now, 6)));
    }
  }

  async function add() {
    setBusy(true);
    try {
      const r = await addWaCampaign({ product, startsOn, endsOn, note });
      if (r.ok) {
        toast.success("Campaign saved");
        setNote("");
        await load();
      } else {
        toast.error(r.error);
      }
    } catch {
      toast.error("Failed to save");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await deleteWaCampaign(id);
      setCampaigns((c) => c.filter((x) => x.id !== id));
      toast.success("Removed");
    } catch {
      toast.error("Failed");
    }
  }

  const fmt = (s: string) =>
    new Date(s + "T00:00:00").toLocaleDateString([], { month: "short", day: "numeric" });

  const activeCount = campaigns.filter((c) => c.active).length;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white">
      <Toaster position="top-right" />

      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="bg-orange-100 dark:bg-orange-900/20 p-3 rounded-lg">
            <Megaphone className="w-6 h-6 text-orange-600 dark:text-orange-400" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">WhatsApp Ad Campaigns</h1>
            <p className="text-sm text-gray-500">
              Tell the bot which product’s ad is running — it scopes new chats to it.
            </p>
          </div>
        </div>
        <button
          onClick={load}
          className="flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition text-sm"
        >
          <RefreshCw className="w-4 h-4" /> Refresh
        </button>
      </div>

      {/* Add form */}
      <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5 mb-6 max-w-2xl">
        <h2 className="font-semibold mb-4 flex items-center gap-2">
          <Plus className="w-4 h-4" /> Set the running ad
        </h2>

        <label className="block text-sm text-gray-500 mb-1">Product</label>
        <select
          value={product}
          onChange={(e) => setProduct(e.target.value)}
          className="w-full mb-4 px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-orange-500/40"
        >
          {products.length === 0 && <option value="">(no products)</option>}
          {products.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

        <label className="block text-sm text-gray-500 mb-1">When</label>
        <div className="flex gap-2 mb-3">
          {([
            ["today", "Today"],
            ["week", "This week"],
            ["custom", "Custom"],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              onClick={() => applyPreset(k)}
              className={`px-3 py-1.5 rounded-lg text-sm border transition ${
                preset === k
                  ? "bg-orange-600 border-orange-600 text-white"
                  : "border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex gap-3 mb-4">
          <div className="flex-1">
            <label className="block text-xs text-gray-400 mb-1">Start</label>
            <input
              type="date"
              value={startsOn}
              onChange={(e) => {
                setStartsOn(e.target.value);
                setPreset("custom");
              }}
              className="w-full px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
            />
          </div>
          <div className="flex-1">
            <label className="block text-xs text-gray-400 mb-1">End</label>
            <input
              type="date"
              value={endsOn}
              onChange={(e) => {
                setEndsOn(e.target.value);
                setPreset("custom");
              }}
              className="w-full px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
            />
          </div>
        </div>

        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional) — e.g. FB + IG reels"
          className="w-full mb-4 px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-orange-500/40"
        />

        <button
          onClick={add}
          disabled={busy || !product}
          className="bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg flex items-center gap-2 transition text-sm"
        >
          <Plus className="w-4 h-4" /> {busy ? "Saving…" : "Save campaign"}
        </button>
      </div>

      {/* List */}
      <h2 className="font-semibold mb-3">
        Campaigns {activeCount > 0 && <span className="text-green-600">· {activeCount} running now</span>}
      </h2>
      {loading ? (
        <p className="text-gray-500">Loading…</p>
      ) : campaigns.length === 0 ? (
        <div className="text-center py-12 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl">
          <Megaphone className="w-10 h-10 text-gray-400 mx-auto mb-3" />
          <p className="text-gray-500">No campaigns yet. Set the running ad above.</p>
        </div>
      ) : (
        <div className="space-y-2 max-w-2xl">
          {campaigns.map((c) => (
            <div
              key={c.id}
              className={`flex items-center justify-between gap-3 p-4 rounded-xl border ${
                c.active
                  ? "bg-green-50 dark:bg-green-900/15 border-green-300 dark:border-green-800/50"
                  : "bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700"
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold truncate">{c.product}</span>
                  {c.active ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-green-700 dark:text-green-400">
                      <CheckCircle2 className="w-3.5 h-3.5" /> RUNNING NOW
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
                      <Clock className="w-3.5 h-3.5" /> {new Date(c.endsOn + "T00:00:00") < new Date() ? "ended" : "scheduled"}
                    </span>
                  )}
                </div>
                <p className="text-sm text-gray-500">
                  {fmt(c.startsOn)} – {fmt(c.endsOn)}
                  {c.note ? ` · ${c.note}` : ""}
                </p>
              </div>
              <button
                onClick={() => remove(c.id)}
                className="text-gray-400 hover:text-red-500 transition p-2"
                title="Remove"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
