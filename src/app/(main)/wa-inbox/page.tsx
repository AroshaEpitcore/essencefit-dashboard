"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import toast, { Toaster } from "react-hot-toast";
import {
  MessageCircle,
  RefreshCw,
  Send,
  Pause,
  Play,
  Bot,
  User,
  Search,
  ImagePlus,
  ArrowLeft,
  Tag,
  Check,
  Mic,
  Square,
  X,
  Maximize2,
  Minimize2,
  Package,
  Megaphone,
  Trash2,
} from "lucide-react";
import {
  listWaConversations,
  getWaThread,
  sendWaReply,
  sendWaImage,
  uploadWaImage,
  uploadWaVoice,
  setWaPaused,
  markWaRead,
  setWaLabels,
  draftOrderFromChat,
  sendFollowupNow,
  clearWaChat,
  type WaThread,
} from "./actions";
import { placeWaPending } from "../wa-orders/actions";
import type { PendingOrder } from "@/lib/waPendingOrders";
import { startVoiceRecording, type VoiceRecorder } from "./recorder";
import type { WaConvoSummary } from "@/lib/waConvo";
import { WA_LABELS, waLabel } from "@/lib/waLabels";

// Quick-send presets (public /wa/ images) so the owner can re-send charts/colours
// in one tap without hunting for a URL.
const IMAGE_PRESETS: { label: string; url: string }[] = [
  { label: "Corduroy size chart", url: "/wa/corduroy-size-chart.jpg" },
  { label: "Corduroy colours 1", url: "/wa/corduroy-colours-1.jpg" },
  { label: "Corduroy colours 2", url: "/wa/corduroy-colours-2.jpg" },
  { label: "Shorts size chart", url: "/wa/shorts-size-chart.jpg" },
  { label: "CK colours", url: "/wa/ck-colours.jpg" },
  { label: "Ceylon colours", url: "/wa/ceylon-colours.jpg" },
  { label: "Eddie colours", url: "/wa/eddie-colours.jpg" },
];

// --- Real-WhatsApp chat theme ---------------------------------------------
// The faint tiled doodle behind the messages (semi-transparent so it reads on
// the beige light bg AND the near-black dark bg). Kept tiny + inline so there's
// no external asset to load.
const WA_DOODLE =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140' viewBox='0 0 140 140'>` +
      `<g fill='none' stroke='#9e9e9e' stroke-opacity='0.07' stroke-width='2' stroke-linecap='round'>` +
      `<circle cx='20' cy='20' r='6'/><path d='M60 15 l0 14 M53 22 l14 0'/>` +
      `<path d='M100 25 q8 -10 16 0'/><circle cx='120' cy='60' r='5'/>` +
      `<path d='M30 70 l8 0 M34 66 l0 8'/><path d='M80 82 q10 8 0 16'/>` +
      `<circle cx='110' cy='110' r='6'/><path d='M20 110 q10 -8 20 0'/><path d='M62 120 l0 12'/>` +
      `</g></svg>`
  );
const waThreadBg: React.CSSProperties = {
  backgroundImage: `url("${WA_DOODLE}")`,
  backgroundRepeat: "repeat",
};

// Clock for a message bubble: time only if today, else "Mon 3:04 PM".
function fmtWhen(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const clock = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return clock;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${clock}`;
}

// Short relative age for the conversation list ("now", "5m", "3h", "2d").
function fmtAgo(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const s = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

const REFRESH_MS = 15000; // auto-pull new messages every 15s

// Downscale a device photo in the browser so it's under WhatsApp's 5MB limit and
// uploads fast. Falls back to the original on any failure or unsupported type.
async function shrinkImage(file: File): Promise<File> {
  if (!/image\/(jpeg|jpg|png|webp)/i.test(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 1600;
    let { width, height } = bitmap;
    if (width > maxDim || height > maxDim) {
      const scale = Math.min(maxDim / width, maxDim / height);
      width = Math.round(width * scale);
      height = Math.round(height * scale);
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], (file.name.replace(/\.\w+$/, "") || "image") + ".jpg", {
      type: "image/jpeg",
    });
  } catch {
    return file;
  }
}

/* ---- Customer identity (WhatsApp gives us no profile photo) ---------------
 * A deterministic initials avatar stands in for the missing picture: same
 * number → same colour every time, so chats are visually scannable. Plus a row
 * of "who is this" badges in the header (order history, returns, source ad). */
function avatarColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return `hsl(${h} 42% 42%)`;
}
function initialsFor(name: string | null, id: string): string {
  const n = (name || "").trim();
  if (n) {
    const parts = n.split(/\s+/).filter(Boolean);
    const first = parts[0]?.[0] ?? "";
    const last = parts.length > 1 ? parts[parts.length - 1][0] : "";
    return ((first + last) || n[0]).toUpperCase();
  }
  const digits = id.replace(/\D/g, "");
  return digits.slice(-2) || "👤"; // no name → last 2 digits of the number
}
function Avatar({ id, name, size = 40 }: { id: string; name: string | null; size?: number }) {
  return (
    <span
      className="shrink-0 rounded-full flex items-center justify-center text-white font-semibold select-none"
      style={{ width: size, height: size, background: avatarColor(id), fontSize: size * 0.38 }}
      aria-hidden
    >
      {initialsFor(name, id)}
    </span>
  );
}

function fmtDateShort(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? null
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
function CustomerBadges({
  customer,
  referral,
}: {
  customer: WaThread["customer"];
  referral: WaThread["referral"];
}) {
  const badges: React.ReactNode[] = [];
  if (customer.isRestricted) {
    badges.push(
      <span key="r" className="text-[10px] px-1.5 py-0.5 rounded font-semibold bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">
        ⛔ Restricted
      </span>
    );
  }
  if (customer.orderCount > 0) {
    const last = fmtDateShort(customer.lastOrderDate);
    badges.push(
      <span
        key="o"
        title={last ? `Last order: ${last}` : undefined}
        className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300"
      >
        ↩ Returning · {customer.orderCount} order{customer.orderCount > 1 ? "s" : ""}
      </span>
    );
  }
  if (customer.returnedCount > 0) {
    badges.push(
      <span key="rt" className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
        ⚠ {customer.returnedCount} return{customer.returnedCount > 1 ? "s" : ""}
      </span>
    );
  }
  if (referral) {
    const txt = (referral.headline || referral.body || "Click-to-WhatsApp ad").trim();
    badges.push(
      <span
        key="ad"
        title={referral.sourceUrl || txt}
        className="text-[10px] px-1.5 py-0.5 rounded max-w-[220px] truncate bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300"
      >
        📣 {txt.length > 30 ? txt.slice(0, 30) + "…" : txt}
      </span>
    );
  }
  if (!badges.length) return null;
  return <div className="flex flex-wrap gap-1 mt-1">{badges}</div>;
}

export default function WaInboxPage() {
  const [convos, setConvos] = useState<WaConvoSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<WaThread | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [togglingPause, setTogglingPause] = useState(false);
  const [clearingChat, setClearingChat] = useState(false);
  const [query, setQuery] = useState("");
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [manualOnly, setManualOnly] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [showLabels, setShowLabels] = useState(false);
  const [showImgPanel, setShowImgPanel] = useState(false);
  const [imgUrl, setImgUrl] = useState("");
  const [sendingImg, setSendingImg] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [sendingVoice, setSendingVoice] = useState(false);
  const [orderDraft, setOrderDraft] = useState<PendingOrder | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [sendingFollowup, setSendingFollowup] = useState(false);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const recTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const msgsRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true); // keep pinned to the latest message
  const fileRef = useRef<HTMLInputElement | null>(null);
  const queryRef = useRef(""); // current search term (so the 15s poll respects it)
  const failStreakRef = useRef(0); // consecutive load failures → detect deploy skew

  // A server action that 404s repeatedly means this TAB is running an old bundle
  // after a deploy (the action IDs changed) — the POSTs loop forever otherwise.
  // Reload ONCE to pick up the new bundle; a 60s guard prevents a reload loop if
  // the backend is genuinely down.
  const noteLoadOk = useCallback(() => {
    failStreakRef.current = 0;
  }, []);
  const noteLoadFail = useCallback(() => {
    failStreakRef.current += 1;
    if (failStreakRef.current < 3) return;
    try {
      const KEY = "wa_inbox_reloaded_at";
      const last = Number(sessionStorage.getItem(KEY) || 0);
      if (Date.now() - last > 60_000) {
        sessionStorage.setItem(KEY, String(Date.now()));
        window.location.reload();
      }
    } catch {
      /* sessionStorage unavailable — skip the auto-reload */
    }
  }, []);

  // `silent` refreshes (the 15s auto-poll) skip the spinners/toasts so the list
  // and open chat update in place without flicker when new messages arrive.
  const loadList = useCallback(async (silent = false) => {
    if (!silent) setLoadingList(true);
    try {
      setConvos(await listWaConversations(queryRef.current || undefined));
      noteLoadOk();
    } catch {
      noteLoadFail();
      if (!silent) toast.error("Failed to load conversations");
    } finally {
      if (!silent) setLoadingList(false);
    }
  }, [noteLoadOk, noteLoadFail]);

  const loadThread = useCallback(
    async (waId: string, silent = false) => {
      if (!silent) setLoadingThread(true);
      try {
        // Retry a couple of times — a transient DB/pooler blip shouldn't surface
        // as "Failed to load chat" when a quick retry succeeds.
        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            setThread(await getWaThread(waId));
            noteLoadOk();
            return;
          } catch (e) {
            lastErr = e;
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          }
        }
        throw lastErr;
      } catch {
        noteLoadFail();
        if (!silent) toast.error("Failed to load chat");
      } finally {
        if (!silent) setLoadingThread(false);
      }
    },
    [noteLoadOk, noteLoadFail]
  );

  useEffect(() => {
    loadList();
  }, [loadList]);

  // Debounced server-side search — matches number, name, product AND chat text
  // (addresses, names, phone numbers the customer typed).
  useEffect(() => {
    queryRef.current = query;
    const t = setTimeout(() => loadList(true), 300);
    return () => clearTimeout(t);
  }, [query, loadList]);

  useEffect(() => {
    if (!selected) return;
    loadThread(selected);
    // Opening a chat marks it read — clear its red badge (optimistically + server).
    setConvos((cs) => cs.map((c) => (c.waId === selected ? { ...c, unread: false, unreadCount: 0 } : c)));
    markWaRead(selected).catch(() => {});
  }, [selected, loadThread]);

  // Auto-poll for new messages so the inbox stays live without manual refresh.
  useEffect(() => {
    const id = setInterval(() => {
      loadList(true);
      if (selected) loadThread(selected, true);
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadList, loadThread, selected]);

  // Refresh instantly when the owner switches back to this tab (e.g. after
  // replying from their phone) — don't make them wait for the next poll.
  useEffect(() => {
    const refreshNow = () => {
      if (document.visibilityState !== "visible") return;
      loadList(true);
      if (selected) loadThread(selected, true);
    };
    window.addEventListener("focus", refreshNow);
    document.addEventListener("visibilitychange", refreshNow);
    return () => {
      window.removeEventListener("focus", refreshNow);
      document.removeEventListener("visibilitychange", refreshNow);
    };
  }, [loadList, loadThread, selected]);

  // Opening a different chat should always jump to the latest message.
  useEffect(() => {
    stickBottomRef.current = true;
    setShowLabels(false);
  }, [selected]);

  // Keep the message list pinned to the bottom (latest) when it updates — but
  // only if the owner is already near the bottom, so scrolling up to read old
  // messages isn't yanked back down by the 15s poll. Scrolls WITHIN the list
  // only (never the page).
  useEffect(() => {
    const el = msgsRef.current;
    if (el && stickBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [thread]);

  function onMsgsScroll() {
    const el = msgsRef.current;
    if (el) stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  async function send() {
    if (!selected || !reply.trim()) return;
    setSending(true);
    try {
      const r = await sendWaReply(selected, reply);
      if (r.ok) {
        setReply("");
        await loadThread(selected);
        loadList();
      } else {
        toast.error(r.error, { duration: 6000 });
      }
    } catch {
      toast.error("Failed to send");
    } finally {
      setSending(false);
    }
  }

  async function sendImg(url: string) {
    if (!selected || !url.trim()) return;
    setSendingImg(true);
    try {
      const r = await sendWaImage(selected, url.trim());
      if (r.ok) {
        setImgUrl("");
        setShowImgPanel(false);
        await loadThread(selected);
        loadList();
        toast.success("Image sent");
      } else {
        toast.error(r.error, { duration: 6000 });
      }
    } catch {
      toast.error("Failed to send image");
    } finally {
      setSendingImg(false);
    }
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // let the same files be picked again later
    if (!files.length || !selected) return;
    setSendingImg(true);
    try {
      let okCount = 0;
      for (const f of files) {
        const img = await shrinkImage(f);
        const fd = new FormData();
        fd.append("file", img);
        const r = await uploadWaImage(selected, fd);
        if (r.ok) okCount++;
        else toast.error(r.error, { duration: 6000 });
      }
      if (okCount) {
        setShowImgPanel(false);
        await loadThread(selected);
        loadList();
        toast.success(`${okCount} image${okCount > 1 ? "s" : ""} sent`);
      }
    } catch {
      toast.error("Failed to send images");
    } finally {
      setSendingImg(false);
    }
  }

  // ---- Manual voice notes (recorded live in the inbox; never sent by the bot) ----
  function clearRecTimer() {
    if (recTimerRef.current) {
      clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
  }

  async function startRec() {
    if (!selected || !windowOpen || recording || sendingVoice) return;
    try {
      recorderRef.current = await startVoiceRecording();
      setRecSecs(0);
      setRecording(true);
      recTimerRef.current = setInterval(() => setRecSecs((s) => s + 1), 1000);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start recording — allow mic access.");
    }
  }

  async function stopRecAndSend() {
    const r = recorderRef.current;
    if (!r || !selected) return;
    clearRecTimer();
    recorderRef.current = null;
    setRecording(false);
    setSendingVoice(true);
    try {
      const file = await r.stop();
      const fd = new FormData();
      fd.append("file", file);
      const res = await uploadWaVoice(selected, fd);
      if (res.ok) {
        await loadThread(selected);
        loadList();
        toast.success("Voice note sent");
      } else {
        toast.error(res.error, { duration: 6000 });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to send the voice note");
    } finally {
      setSendingVoice(false);
      setRecSecs(0);
    }
  }

  function cancelRec() {
    clearRecTimer();
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecording(false);
    setRecSecs(0);
  }

  // Abandon any recording when switching chats or unmounting (frees the mic).
  useEffect(() => {
    return () => {
      clearRecTimer();
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, [selected]);

  // Build an order from the (manual/paused) chat: AI reads it → pending order →
  // review panel → place through the normal pipeline (confirmation + invoice).
  async function createOrderFromChat() {
    if (!selected || drafting) return;
    setDrafting(true);
    try {
      const r = await draftOrderFromChat(selected);
      if (r.ok) setOrderDraft(r.order);
      else toast.error(r.error, { duration: 7000 });
    } catch {
      toast.error("Couldn't read the chat — try again.");
    } finally {
      setDrafting(false);
    }
  }

  async function placeDraftedOrder() {
    if (!orderDraft || placing) return;
    setPlacing(true);
    try {
      const r = await placeWaPending(orderDraft.id);
      if (r.ok) {
        toast.success("Order placed ✅ — confirmation + invoice sent");
        setOrderDraft(null);
        if (selected) await loadThread(selected);
        loadList();
      } else {
        toast.error(r.error, { duration: 8000 });
      }
    } catch {
      toast.error("Failed to place the order.");
    } finally {
      setPlacing(false);
    }
  }

  async function sendFollowup() {
    if (!selected || sendingFollowup) return;
    setSendingFollowup(true);
    try {
      const r = await sendFollowupNow(selected);
      if (r.ok) {
        toast.success("Follow-up sent — check the ticks");
        await loadThread(selected);
        loadList();
      } else {
        toast.error(r.error, { duration: 8000 });
      }
    } catch {
      toast.error("Failed to send the follow-up.");
    } finally {
      setSendingFollowup(false);
    }
  }

  async function togglePause() {
    if (!thread) return;
    setTogglingPause(true);
    const next = !thread.paused;
    try {
      await setWaPaused(thread.waId, next);
      setThread({ ...thread, paused: next });
      setConvos((cs) => cs.map((c) => (c.waId === thread.waId ? { ...c, paused: next } : c)));
      toast.success(next ? "Bot paused — you're replying manually" : "Bot resumed");
    } catch {
      toast.error("Failed to toggle");
    } finally {
      setTogglingPause(false);
    }
  }

  // Clear this chat (testing): wipe history + sent-images + resolved product so
  // the next message starts fresh. Confirm first — it can't be undone.
  async function clearChat() {
    if (!thread || clearingChat) return;
    if (!window.confirm(`Clear the chat with ${title(thread)}? This wipes the message history and starts a fresh conversation. It can't be undone.`)) {
      return;
    }
    setClearingChat(true);
    try {
      const r = await clearWaChat(thread.waId);
      if (r.ok) {
        toast.success("Chat cleared — fresh start");
        await loadThread(thread.waId);
        loadList();
      } else {
        toast.error(r.error, { duration: 6000 });
      }
    } catch {
      toast.error("Failed to clear the chat.");
    } finally {
      setClearingChat(false);
    }
  }

  // Toggle a label on the open thread — optimistic, with server persist.
  async function toggleLabel(key: string) {
    if (!thread) return;
    const next = thread.labels.includes(key)
      ? thread.labels.filter((k) => k !== key)
      : [...thread.labels, key];
    setThread({ ...thread, labels: next });
    setConvos((cs) => cs.map((c) => (c.waId === thread.waId ? { ...c, labels: next } : c)));
    try {
      await setWaLabels(thread.waId, next);
    } catch {
      toast.error("Failed to update labels");
      if (selected) loadThread(selected, true);
      loadList(true);
    }
  }

  const title = (c: { profileName: string | null; waId: string }) =>
    c.profileName || `+${c.waId}`;

  // Number of chats with unread customer messages — shown in the filter row and
  // the browser tab so new messages are noticed even from another tab.
  const unreadChats = convos.filter((c) => c.unread).length;
  useEffect(() => {
    const base = "WhatsApp Inbox";
    document.title = unreadChats > 0 ? `(${unreadChats}) ${base}` : base;
    return () => {
      document.title = base;
    };
  }, [unreadChats]);

  // Server-side search already filtered; here we narrow by the chosen label and
  // (optionally) to only manual/paused chats or only unread chats.
  let filtered = labelFilter
    ? convos.filter((c) => (c.labels ?? []).includes(labelFilter))
    : convos;
  if (manualOnly) filtered = filtered.filter((c) => c.paused);
  if (unreadOnly) filtered = filtered.filter((c) => c.unread);

  // WhatsApp's 24-hour free-reply window: a normal message can only be sent for
  // free (and at all) within 24h of the customer's LAST message. Outside it, the
  // send is disabled (WhatsApp rejects free text; it would need a paid template).
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const sinceInbound = thread?.lastInboundAt
    ? Date.now() - new Date(thread.lastInboundAt).getTime()
    : null;
  const windowOpen = sinceInbound !== null && sinceInbound < WINDOW_MS;
  const hoursLeft =
    sinceInbound !== null ? Math.max(0, Math.ceil((WINDOW_MS - sinceInbound) / 3_600_000)) : 0;

  // Full-screen mode: fill the whole monitor (sidebar/topbar + browser chrome
  // gone), like WhatsApp Web. Esc exits (browser default). Safari uses webkit*.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => {
      const d = document as Document & { webkitFullscreenElement?: Element };
      setIsFullscreen(!!(document.fullscreenElement || d.webkitFullscreenElement));
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);
  function toggleFullscreen() {
    const el = rootRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    if (!el) return;
    if (document.fullscreenElement || d.webkitFullscreenElement) {
      (document.exitFullscreen || d.webkitExitFullscreen)?.call(document);
    } else {
      (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
    }
  }

  return (
    <div
      ref={rootRef}
      className={
        isFullscreen
          ? "text-gray-900 dark:text-white flex flex-col min-h-0 h-screen w-screen p-3 sm:p-4 bg-white dark:bg-gray-900 overflow-hidden"
          : "text-gray-900 dark:text-white h-full flex flex-col min-h-0"
      }
    >
      <Toaster position="top-right" />

      {orderDraft && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => !placing && setOrderDraft(null)}
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-xl w-full max-w-md max-h-[85vh] overflow-y-auto p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-bold flex items-center gap-2">
              <Package className="w-5 h-5" /> Create order from chat
            </h3>
            <p className="text-xs text-gray-500 mb-3">Read from the conversation — check it, then place.</p>

            <div className="space-y-1.5 mb-3">
              {orderDraft.items.map((it, i) => {
                const bad = !it.variantId;
                const low = !bad && it.inStock != null && it.inStock < it.qty;
                return (
                  <div key={i} className="flex justify-between gap-3 text-sm">
                    <span className="min-w-0">
                      {it.qty} × {it.product} — {it.size} / {it.colour}
                      {bad && <span className="text-red-600"> ⚠ not matched</span>}
                      {low && <span className="text-amber-600"> ⚠ only {it.inStock} left</span>}
                    </span>
                    <span className="shrink-0">Rs {(it.price * it.qty).toLocaleString("en-LK")}</span>
                  </div>
                );
              })}
            </div>

            <div className="text-sm border-t border-gray-200 dark:border-gray-700 pt-2 mb-3 space-y-0.5">
              <div className="flex justify-between"><span className="text-gray-500">Subtotal</span><span>Rs {orderDraft.subtotal.toLocaleString("en-LK")}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Delivery</span><span>{orderDraft.deliveryFee > 0 ? `Rs ${orderDraft.deliveryFee.toLocaleString("en-LK")}` : "FREE"}</span></div>
              <div className="flex justify-between font-bold"><span>Total</span><span>Rs {orderDraft.total.toLocaleString("en-LK")}</span></div>
            </div>

            <div className="text-xs text-gray-600 dark:text-gray-300 mb-4 space-y-0.5">
              <div><span className="font-semibold">Name:</span> {orderDraft.customerName || "—"}</div>
              <div><span className="font-semibold">Phone:</span> {orderDraft.phone || "—"}</div>
              <div><span className="font-semibold">Address:</span> {orderDraft.address || "—"}</div>
            </div>

            {orderDraft.items.some((it) => !it.variantId) && (
              <p className="text-xs text-red-600 mb-3">
                Some items didn&apos;t match a product/size/colour. Fix it in the chat and retry, or complete it in WA Orders.
              </p>
            )}

            <div className="flex items-center gap-2">
              <button
                onClick={placeDraftedOrder}
                disabled={placing}
                className="flex-1 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm transition"
              >
                {placing ? "Placing…" : "Place order ✅"}
              </button>
              <a
                href="/wa-orders"
                className="px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 text-sm hover:bg-gray-100 dark:hover:bg-gray-800 transition"
              >
                WA Orders
              </a>
              <button
                onClick={() => setOrderDraft(null)}
                disabled={placing}
                className="px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 text-sm hover:bg-gray-100 dark:hover:bg-gray-800 transition disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between mb-3 sm:mb-4 gap-2">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="bg-green-100 dark:bg-green-900/20 p-2 sm:p-3 rounded-lg shrink-0">
            <MessageCircle className="w-5 h-5 sm:w-6 sm:h-6 text-green-600 dark:text-green-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold truncate">WhatsApp Inbox</h1>
            <p className="hidden sm:block text-sm text-gray-500">
              Read any chat and reply by hand. Pause the bot to take over.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={toggleFullscreen}
            title={isFullscreen ? "Exit full screen (Esc)" : "Full screen"}
            className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition text-sm"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            <span className="hidden sm:inline">{isFullscreen ? "Exit" : "Full screen"}</span>
          </button>
          <button
            onClick={() => {
              loadList();
              if (selected) loadThread(selected);
            }}
            className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition text-sm"
          >
            <RefreshCw className="w-4 h-4" />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      <div className="flex flex-col md:grid md:grid-cols-3 gap-4 flex-1 min-h-0">
        {/* Conversation list — full screen on mobile, hidden there once a chat is open */}
        <div className={`md:col-span-1 flex-1 md:flex-initial min-h-0 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl flex-col overflow-hidden ${selected ? "hidden md:flex" : "flex"}`}>
          <div className="p-3 border-b border-gray-200 dark:border-gray-700">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, number, address, any chat text…"
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-green-500/40"
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              <button
                onClick={() => setUnreadOnly((v) => !v)}
                title="Show only unread chats"
                className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full border transition flex items-center gap-1 ${
                  unreadOnly
                    ? "bg-red-500 text-white border-red-500"
                    : unreadChats > 0
                    ? "border-red-300 dark:border-red-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                    : "border-gray-300 dark:border-gray-600 text-gray-400"
                }`}
              >
                Unread
                {unreadChats > 0 && (
                  <span
                    className={`min-w-[16px] text-center rounded-full px-1 ${
                      unreadOnly ? "bg-white/30" : "bg-red-500 text-white"
                    }`}
                  >
                    {unreadChats}
                  </span>
                )}
              </button>
              <button
                onClick={() => setLabelFilter(null)}
                className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full border transition ${
                  labelFilter === null
                    ? "bg-gray-800 text-white border-gray-800 dark:bg-gray-200 dark:text-gray-900 dark:border-gray-200"
                    : "border-gray-300 dark:border-gray-600 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
                }`}
              >
                All
              </button>
              <button
                onClick={() => setManualOnly((v) => !v)}
                title="Show only chats you've taken over (bot paused)"
                className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full border transition ${
                  manualOnly
                    ? "bg-amber-500 text-white border-amber-500"
                    : "border-gray-300 dark:border-gray-600 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
                }`}
              >
                Manual
              </button>
              {WA_LABELS.map((l) => (
                <button
                  key={l.key}
                  onClick={() => setLabelFilter(labelFilter === l.key ? null : l.key)}
                  className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full border transition ${
                    labelFilter === l.key
                      ? `${l.chip} border-transparent ring-1 ring-current`
                      : "border-gray-300 dark:border-gray-600 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
                  }`}
                >
                  {l.name}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {loadingList ? (
              <p className="text-gray-500 text-sm p-4">Loading…</p>
            ) : filtered.length === 0 ? (
              <p className="text-gray-500 text-sm p-4">No conversations.</p>
            ) : (
              filtered.map((c) => (
                <button
                  key={c.waId}
                  onClick={() => setSelected(c.waId)}
                  className={`w-full text-left px-4 py-3 border-b border-gray-100 dark:border-gray-700/50 hover:bg-gray-50 dark:hover:bg-gray-700/40 transition ${
                    selected === c.waId ? "bg-green-50 dark:bg-green-900/20" : ""
                  }`}
                >
                  <div className="flex gap-3">
                  <Avatar id={c.waId} name={c.profileName} size={38} />
                  <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`truncate flex items-center gap-1.5 min-w-0 ${c.unread ? "font-bold" : "font-medium"}`}>
                      {c.unread && (
                        <span
                          className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0 animate-pulse"
                          title="New message from this customer"
                        />
                      )}
                      <span className="truncate">{title(c)}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {c.unreadCount > 0 && (
                        <span className="min-w-[18px] text-center text-[11px] font-bold text-white bg-red-500 px-1.5 py-0.5 rounded-full">
                          {c.unreadCount > 9 ? "9+" : c.unreadCount}
                        </span>
                      )}
                      {c.paused && (
                        <span className="text-[10px] uppercase font-semibold text-amber-600 bg-amber-100 dark:bg-amber-900/30 px-1.5 py-0.5 rounded">
                          Manual
                        </span>
                      )}
                      <span className="text-[11px] text-gray-400">{fmtAgo(c.updatedAt)}</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-gray-500 mt-0.5">
                    {c.lastRole === "user" ? (
                      <User className="w-3 h-3 shrink-0" />
                    ) : (
                      <Bot className="w-3 h-3 shrink-0" />
                    )}
                    <span
                      className={`truncate ${
                        c.unread ? "text-gray-900 dark:text-white font-semibold" : ""
                      }`}
                    >
                      {c.lastText ?? "—"}
                    </span>
                  </div>
                  {c.productName && (
                    <span className="inline-block mt-1 text-[10px] text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/20 px-1.5 py-0.5 rounded">
                      {c.productName}
                    </span>
                  )}
                  {(c.labels?.length ?? 0) > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {c.labels.map((k) => {
                        const l = waLabel(k);
                        return l ? (
                          <span key={k} className={`text-[10px] px-1.5 py-0.5 rounded ${l.chip}`}>
                            {l.name}
                          </span>
                        ) : null;
                      })}
                    </div>
                  )}
                  </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Thread — full screen on mobile only when a chat is selected */}
        <div className={`md:col-span-2 flex-1 md:flex-initial min-h-0 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl flex-col overflow-hidden ${selected ? "flex" : "hidden md:flex"}`}>
          {!selected ? (
            <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">
              Select a conversation to view the chat.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700 gap-2 bg-[#f0f2f5] dark:bg-[#202c33]">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    onClick={() => setSelected(null)}
                    className="md:hidden shrink-0 -ml-1 p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition"
                    title="Back to conversations"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  {selected && <Avatar id={selected} name={thread?.profileName ?? null} />}
                  <div className="min-w-0">
                    <p className="font-semibold truncate">
                      {thread?.profileName || (selected ? `+${selected}` : "")}
                    </p>
                    <p className="text-xs text-gray-500">+{selected}</p>
                    {thread && <CustomerBadges customer={thread.customer} referral={thread.referral} />}
                    {thread && thread.labels.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {thread.labels.map((k) => {
                          const l = waLabel(k);
                          return l ? (
                            <span key={k} className={`text-[10px] px-1.5 py-0.5 rounded ${l.chip}`}>
                              {l.name}
                            </span>
                          ) : null;
                        })}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="relative">
                    <button
                      onClick={() => setShowLabels((s) => !s)}
                      disabled={!thread}
                      title="Labels"
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border transition disabled:opacity-50 ${
                        showLabels
                          ? "bg-gray-100 dark:bg-gray-700 border-gray-300 dark:border-gray-600"
                          : "border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800"
                      }`}
                    >
                      <Tag className="w-4 h-4" />
                      <span className="hidden sm:inline">Labels</span>
                    </button>
                    {showLabels && thread && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setShowLabels(false)} aria-hidden="true" />
                        <div className="absolute right-0 top-full mt-1 z-20 w-56 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg p-1">
                          {WA_LABELS.map((l) => {
                            const active = thread.labels.includes(l.key);
                            return (
                              <button
                                key={l.key}
                                onClick={() => toggleLabel(l.key)}
                                className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-gray-100 dark:hover:bg-gray-700"
                              >
                                <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded ${l.chip}`}>
                                  {l.name}
                                </span>
                                {active && <Check className="w-4 h-4 text-green-600 dark:text-green-400 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                  <button
                    onClick={sendFollowup}
                    disabled={sendingFollowup || !thread}
                    title="Send the review follow-up message to this customer now"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition disabled:opacity-50"
                  >
                    <Megaphone className="w-4 h-4" />
                    <span className="hidden sm:inline">{sendingFollowup ? "Sending…" : "Follow-up"}</span>
                  </button>
                  <button
                    onClick={createOrderFromChat}
                    disabled={drafting || !thread}
                    title="Read this chat and build an order to place"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition disabled:opacity-50"
                  >
                    <Package className="w-4 h-4" />
                    <span className="hidden sm:inline">{drafting ? "Reading…" : "Create order"}</span>
                  </button>
                  <button
                    onClick={clearChat}
                    disabled={clearingChat || !thread}
                    title="Clear this chat's history and start fresh (for testing)"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm border border-gray-300 dark:border-gray-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span className="hidden sm:inline">{clearingChat ? "Clearing…" : "Clear chat"}</span>
                  </button>
                  <button
                    onClick={togglePause}
                    disabled={togglingPause || !thread}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm transition disabled:opacity-50 ${
                      thread?.paused
                        ? "bg-green-600 hover:bg-green-700 text-white"
                        : "bg-amber-500 hover:bg-amber-600 text-white"
                    }`}
                  >
                    {thread?.paused ? (
                      <>
                        <Play className="w-4 h-4" /> Resume bot
                      </>
                    ) : (
                      <>
                        <Pause className="w-4 h-4" /> Take over
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div
                ref={msgsRef}
                onScroll={onMsgsScroll}
                style={waThreadBg}
                className="flex-1 overflow-y-auto p-4 space-y-1.5 bg-[#efeae2] dark:bg-[#0b141a]"
              >
                {loadingThread && !thread ? (
                  <p className="text-gray-500 text-sm">Loading…</p>
                ) : thread && thread.history.length === 0 ? (
                  <p className="text-gray-400 text-sm">No messages yet.</p>
                ) : (
                  thread?.history.map((m, i) => (
                    <div
                      key={i}
                      className={`flex ${m.role === "user" ? "justify-start" : "justify-end"}`}
                    >
                      <div
                        className={`relative max-w-[80%] rounded-lg px-2.5 py-1.5 text-sm shadow-sm whitespace-pre-wrap break-words ${
                          m.role === "user"
                            ? "bg-white text-gray-900 dark:bg-[#202c33] dark:text-gray-100 rounded-tl-none"
                            : "bg-[#d9fdd3] text-gray-900 dark:bg-[#005c4b] dark:text-gray-100 rounded-tr-none"
                        }`}
                      >
                        {m.media ? (
                          (() => {
                            const src = m.media.url || `/api/wa/media/${m.media.id}`;
                            const mime = m.media.mime || "";
                            const kind =
                              m.media.kind ||
                              (mime.startsWith("audio/")
                                ? "audio"
                                : mime.startsWith("video/")
                                ? "video"
                                : mime && !mime.startsWith("image/")
                                ? "document"
                                : "image");
                            if (kind === "audio") {
                              return (
                                <div>
                                  <audio controls src={src} className="max-w-[240px]" />
                                  {m.media.caption && <div className="mt-1">{m.media.caption}</div>}
                                </div>
                              );
                            }
                            if (kind === "video") {
                              return (
                                <div>
                                  <video controls src={src} className="rounded-lg max-w-[240px] max-h-[280px]" />
                                  {m.media.caption && <div className="mt-1">{m.media.caption}</div>}
                                </div>
                              );
                            }
                            if (kind === "document") {
                              return (
                                <a href={src} target="_blank" rel="noopener noreferrer" className="underline">
                                  📄 {m.media.caption || "Document"}
                                </a>
                              );
                            }
                            return (
                              <a href={src} target="_blank" rel="noopener noreferrer">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={src}
                                  alt={m.media.caption || "image"}
                                  className="rounded-lg max-w-[220px] max-h-[260px] object-cover"
                                />
                                {m.media.caption && <div className="mt-1">{m.media.caption}</div>}
                              </a>
                            );
                          })()
                        ) : (
                          m.text
                        )}
                        {(m.ts || (m.role === "model" && m.status)) && (
                          <span className="float-right flex items-center gap-1 ml-2 mt-1 translate-y-0.5 text-[10px] leading-none text-gray-500 dark:text-gray-300/70">
                            {m.ts && fmtWhen(m.ts)}
                            {m.role === "model" && m.status && (
                              <span
                                className={
                                  m.status === "read"
                                    ? "text-sky-500 dark:text-sky-400"
                                    : m.status === "failed"
                                    ? "text-red-500"
                                    : "text-gray-500 dark:text-gray-300/70"
                                }
                                title={m.status === "failed" ? m.error || "failed" : m.status}
                              >
                                {m.status === "failed"
                                  ? `✗ ${m.error || "failed"}`
                                  : m.status === "sent"
                                  ? "✓"
                                  : "✓✓"}
                              </span>
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="border-t border-gray-200 dark:border-gray-700 p-3 bg-[#f0f2f5] dark:bg-[#202c33]">
                {!windowOpen ? (
                  <p className="text-[11px] text-red-600 dark:text-red-400 mb-2">
                    ⛔ 24-hour free reply window closed — you can’t message this customer now.
                    WhatsApp will reject a normal message; it needs a paid template.
                  </p>
                ) : (
                  <p className="text-[11px] text-gray-400 mb-2">
                    Free reply window open · ~{hoursLeft}h left
                    {!thread?.paused && " · hit “Take over” so the bot doesn’t reply over you"}
                  </p>
                )}
                {showImgPanel && (
                  <div className="mb-2 p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={onPickFile}
                    />
                    <button
                      onClick={() => fileRef.current?.click()}
                      disabled={sendingImg || !windowOpen}
                      className="w-full mb-3 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg flex items-center justify-center gap-2 transition text-sm"
                    >
                      <ImagePlus className="w-4 h-4" />
                      {sendingImg ? "Sending…" : "Upload image(s) from computer / phone"}
                    </button>
                    <p className="text-xs text-gray-500 mb-2">…or quick-send a saved image:</p>
                    <div className="flex flex-wrap gap-1.5 mb-3">
                      {IMAGE_PRESETS.map((p) => (
                        <button
                          key={p.url}
                          onClick={() => sendImg(p.url)}
                          disabled={sendingImg || !windowOpen}
                          className="text-xs px-2.5 py-1 rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50 transition"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        value={imgUrl}
                        onChange={(e) => setImgUrl(e.target.value)}
                        placeholder="…or paste a public image URL (https://…)"
                        className="flex-1 px-3 py-2 text-sm rounded-lg bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-green-500/40"
                      />
                      <button
                        onClick={() => sendImg(imgUrl)}
                        disabled={sendingImg || !imgUrl.trim() || !windowOpen}
                        className="bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white px-3 py-2 rounded-lg text-sm transition"
                      >
                        {sendingImg ? "Sending…" : "Send image"}
                      </button>
                    </div>
                  </div>
                )}
                {recording ? (
                  <div className="flex items-center gap-3 px-3 py-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40">
                    <span className="flex items-center gap-2 text-sm text-red-600 dark:text-red-400 font-medium">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-600 animate-pulse" />
                      Recording… {String(Math.floor(recSecs / 60)).padStart(2, "0")}:
                      {String(recSecs % 60).padStart(2, "0")}
                    </span>
                    <div className="flex-1" />
                    <button
                      onClick={cancelRec}
                      title="Discard"
                      className="shrink-0 p-2 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition"
                    >
                      <X className="w-4 h-4" />
                    </button>
                    <button
                      onClick={stopRecAndSend}
                      className="shrink-0 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 transition text-sm"
                    >
                      <Send className="w-4 h-4" />
                      Stop &amp; send
                    </button>
                  </div>
                ) : (
                <div className="flex items-end gap-2">
                  <button
                    onClick={() => setShowImgPanel((s) => !s)}
                    disabled={!windowOpen || sendingVoice}
                    title={windowOpen ? "Send an image" : "24h window closed"}
                    className={`shrink-0 p-2 rounded-lg border transition disabled:opacity-40 ${
                      showImgPanel
                        ? "bg-green-600 border-green-600 text-white"
                        : "border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800"
                    }`}
                  >
                    <ImagePlus className="w-4 h-4" />
                  </button>
                  <button
                    onClick={startRec}
                    disabled={!windowOpen || sendingVoice}
                    title={windowOpen ? "Record a voice note" : "24h window closed"}
                    className="shrink-0 p-2 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition disabled:opacity-40"
                  >
                    {sendingVoice ? (
                      <Square className="w-4 h-4 animate-pulse text-green-600" />
                    ) : (
                      <Mic className="w-4 h-4" />
                    )}
                  </button>
                  <textarea
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        if (windowOpen) send();
                      }
                    }}
                    disabled={!windowOpen}
                    rows={2}
                    placeholder={
                      windowOpen
                        ? "Type a reply…  (Enter to send, Shift+Enter for a new line)"
                        : "24-hour free window closed — you can't message this customer now."
                    }
                    className="flex-1 resize-none px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-green-500/40 disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                  <button
                    onClick={send}
                    disabled={sending || !reply.trim() || !windowOpen}
                    className="bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg flex items-center gap-2 transition text-sm"
                  >
                    <Send className="w-4 h-4" />
                    {sending ? "Sending…" : "Send"}
                  </button>
                </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
