"use client";

import { useCallback, useEffect, useState } from "react";
import {
  MessageCircle, ClipboardList, CheckCircle2, DollarSign, Users, Package, Palette, Hand, TrendingUp,
} from "lucide-react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { getWaBotAnalytics, type WaBotAnalytics } from "./actions";

const RANGES = [
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "90d", label: "Last 90 days" },
  { key: "all", label: "All time" },
];
const nf = (n: number) => n.toLocaleString("en-US");
const rs = (n: number) => `Rs ${Math.round(n).toLocaleString("en-LK")}`;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

function Stat({
  title, value, icon, sub,
}: { title: string; value: string; icon: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-gray-800/50 p-5 rounded-xl border border-gray-200 dark:border-gray-700">
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-500 dark:text-gray-400">{title}</p>
        <span className="text-primary">{icon}</span>
      </div>
      <p className="mt-2 text-3xl font-bold text-gray-900 dark:text-white">{value}</p>
      {sub && <div className="mt-1 text-xs text-gray-400">{sub}</div>}
    </div>
  );
}

// A labelled horizontal bar (width relative to `max`).
function Bar({
  label, value, max, color, suffix,
}: { label: string; value: number; max: number; color: string; suffix?: string }) {
  return (
    <div className="relative flex items-center justify-between py-1.5 px-2 rounded overflow-hidden">
      <div className="absolute inset-y-0 left-0 rounded" style={{ width: `${(value / (max || 1)) * 100}%`, background: color }} />
      <span className="relative text-sm truncate mr-3 text-gray-700 dark:text-gray-200">{label}</span>
      <span className="relative text-sm font-semibold tabular-nums">{nf(value)}{suffix}</span>
    </div>
  );
}

function BarList({
  title, icon, rows, color, empty,
}: {
  title: string; icon: React.ReactNode; color: string; empty: string;
  rows: { label: string; value: number }[];
}) {
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0);
  return (
    <div className="bg-white dark:bg-gray-800/50 p-6 rounded-xl border border-gray-200 dark:border-gray-700">
      <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">{icon} {title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-gray-400">{empty}</p>
      ) : (
        <div className="space-y-1">
          {rows.map((r) => <Bar key={r.label} label={r.label} value={r.value} max={max} color={color} />)}
        </div>
      )}
    </div>
  );
}

// Funnel step: a wide bar with count + conversion from the previous step.
function FunnelStep({
  label, value, top, convFrom, color,
}: { label: string; value: number; top: number; convFrom?: { prev: number; note: string }; color: string }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1 text-sm">
        <span className="font-medium text-gray-700 dark:text-gray-200">{label}</span>
        <span className="tabular-nums font-semibold">
          {nf(value)}
          {convFrom && (
            <span className="ml-2 text-xs font-normal text-gray-400">
              {pct(value, convFrom.prev)}% {convFrom.note}
            </span>
          )}
        </span>
      </div>
      <div className="h-3 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
        <div className="h-full rounded-full" style={{ width: `${(value / (top || 1)) * 100}%`, background: color }} />
      </div>
    </div>
  );
}

export default function WaAnalyticsPage() {
  const [range, setRange] = useState("30d");
  const [data, setData] = useState<WaBotAnalytics | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (key: string) => {
    setLoading(true);
    try {
      setData(await getWaBotAnalytics(key));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(range); }, [range, load]);

  const t = data?.totals;
  const empty = data && t && t.conversations === 0 && t.collected === 0;

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <MessageCircle className="w-6 h-6 text-green-600 dark:text-green-400" /> WhatsApp Bot Analytics
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">How the bot is converting chats into orders.</p>
        </div>
        <div className="inline-flex flex-wrap rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
          {RANGES.map((r) => (
            <button
              key={r.key}
              onClick={() => setRange(r.key)}
              className={`px-3.5 py-2 text-sm font-medium transition-colors border-l first:border-l-0 border-gray-200 dark:border-gray-700 ${
                range === r.key
                  ? "bg-primary text-white"
                  : "bg-white dark:bg-gray-800/50 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {loading && !data ? (
        <div className="py-24 text-center text-gray-400">Loading analytics…</div>
      ) : empty ? (
        <div className="py-20 text-center bg-white dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
          <MessageCircle className="w-10 h-10 mx-auto text-gray-300 mb-3" />
          <p className="font-medium text-gray-700 dark:text-gray-200">No bot activity in this period</p>
          <p className="text-sm text-gray-500 mt-1">Try a wider range — chats appear here as customers message the bot.</p>
        </div>
      ) : data && t ? (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          {/* KPI row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 mb-8">
            <Stat
              title="Conversations" value={nf(t.conversations)}
              icon={<Users className="w-5 h-5" />}
              sub={`${Math.round(t.conversations / data.spanDays)} / day avg`}
            />
            <Stat
              title="Orders collected" value={nf(t.collected)}
              icon={<ClipboardList className="w-5 h-5" />}
              sub={`${pct(t.collected, t.conversations)}% of chats`}
            />
            <Stat
              title="Orders placed" value={nf(t.placed)}
              icon={<CheckCircle2 className="w-5 h-5" />}
              sub={`${pct(t.placed, t.collected)}% of collected`}
            />
            <Stat
              title="Placed revenue" value={rs(t.placedRevenue)}
              icon={<DollarSign className="w-5 h-5" />}
              sub={`from ${nf(t.placed)} placed order${t.placed === 1 ? "" : "s"}`}
            />
          </div>

          {/* Funnel + handoff */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
            <div className="lg:col-span-2 bg-white dark:bg-gray-800/50 p-6 rounded-xl border border-gray-200 dark:border-gray-700">
              <h2 className="text-lg font-semibold mb-4 flex items-center gap-2"><TrendingUp className="w-5 h-5 text-primary" /> Conversion funnel</h2>
              <div className="space-y-4">
                <FunnelStep label="Conversations" value={t.conversations} top={t.conversations} color="#6366f1" />
                <FunnelStep label="Orders collected" value={t.collected} top={t.conversations} color="#22c55e"
                  convFrom={{ prev: t.conversations, note: "of chats" }} />
                <FunnelStep label="Orders placed" value={t.placed} top={t.conversations} color="#14b8a6"
                  convFrom={{ prev: t.collected, note: "of collected" }} />
              </div>
              <p className="mt-4 text-xs text-gray-400">
                {t.pending} pending · {t.rejected} rejected
              </p>
            </div>
            <div className="bg-white dark:bg-gray-800/50 p-6 rounded-xl border border-gray-200 dark:border-gray-700 flex flex-col justify-center">
              <div className="flex items-center justify-between">
                <p className="text-sm text-gray-500 dark:text-gray-400">Needed a human</p>
                <span className="text-amber-500"><Hand className="w-5 h-5" /></span>
              </div>
              <p className="mt-2 text-3xl font-bold">{nf(t.paused)}</p>
              <p className="mt-1 text-xs text-gray-400">
                {pct(t.paused, t.conversations)}% handed off · bot handled {nf(t.conversations - t.paused)} on its own
              </p>
            </div>
          </div>

          {/* Trend */}
          <div className="bg-white dark:bg-gray-800/50 p-6 rounded-xl border border-gray-200 dark:border-gray-700 mb-8">
            <h2 className="text-lg font-semibold mb-4">Chats &amp; orders over time</h2>
            {data.series.length === 0 ? (
              <p className="text-sm text-gray-400">No data in this period.</p>
            ) : (
              <ResponsiveContainer width="100%" height={300}>
                <AreaChart data={data.series} margin={{ left: -18, right: 8, top: 4 }}>
                  <defs>
                    <linearGradient id="gChats" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6366f1" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="gOrders" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#22c55e" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#22c55e" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.3} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={20} />
                  <YAxis tick={{ fontSize: 11 }} allowDecimals={false} width={44} />
                  <Tooltip />
                  <Legend />
                  <Area type="monotone" dataKey="chats" name="Conversations" stroke="#6366f1" strokeWidth={2} fill="url(#gChats)" />
                  <Area type="monotone" dataKey="orders" name="Orders collected" stroke="#22c55e" strokeWidth={2} fill="url(#gOrders)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <BarList
              title="Products asked about" color="rgba(99,102,241,0.18)"
              icon={<MessageCircle className="w-5 h-5 text-primary" />}
              empty="No product interest recorded yet."
              rows={data.topProducts.map((p) => ({ label: p.product, value: p.count }))}
            />
            <BarList
              title="Sizes ordered" color="rgba(20,184,166,0.18)"
              icon={<Package className="w-5 h-5 text-primary" />}
              empty="No order lines yet."
              rows={data.topSizes.map((s) => ({ label: s.size, value: s.qty }))}
            />
            <BarList
              title="Colours ordered" color="rgba(236,72,153,0.18)"
              icon={<Palette className="w-5 h-5 text-primary" />}
              empty="No order lines yet."
              rows={data.topColours.map((c) => ({ label: c.colour, value: c.qty }))}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
