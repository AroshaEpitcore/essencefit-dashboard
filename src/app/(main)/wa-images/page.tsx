"use client";

import { useEffect, useRef, useState } from "react";
import toast, { Toaster } from "react-hot-toast";
import { ImageIcon, RefreshCw, Upload, X, Save, Images, Palette, Ruler, MessageSquareText } from "lucide-react";
import { getWaImagesData, saveWaProductMedia, setProductFreeDeliveryQty, importCatalogImages, importAllCatalogImages } from "./actions";

type Row = {
  collageUrls: string[];
  coloursUrl: string | null;
  colourImages: Record<string, string>;
  sizeChartUrl: string | null;
  welcomeText: string;
  dirty: boolean;
  saving: boolean;
};

// The common line the bot appends after every product's welcome + collages.
const SIZE_ASK_PREVIEW =
  "Size කොහොමද sir / miss? 🙂\nඔයාගේ size එකට available colours list එක මම එවන්නම්.";

// Vercel caps request bodies at ~4.5MB, so a raw phone photo (often 5–12MB) is
// rejected before it reaches /api/upload (a plain-text "Request Entity Too Large").
// Downscale in the browser first so the body is small; the server still re-
// compresses to WebP. Falls back to the original on any canvas error.
async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const max = 1600;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/webp", 0.85));
    bitmap.close?.();
    if (!blob) return file;
    if (blob.size >= file.size && scale === 1) return file; // no gain
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".webp", { type: "image/webp" });
  } catch {
    return file;
  }
}

async function uploadFile(file: File): Promise<string> {
  const toSend = await shrinkImage(file);
  const fd = new FormData();
  fd.append("file", toSend);
  fd.append("folder", "wa");
  const res = await fetch("/api/upload", { method: "POST", body: fd });
  // The body may be plain text (e.g. a 413 "Request Entity Too Large" from the
  // platform) — read as text first so JSON.parse can never crash the handler.
  const raw = await res.text();
  let json: { url?: string; error?: string } | null = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    json = null;
  }
  if (!res.ok || !json?.url) {
    if (res.status === 413) throw new Error("Image too large even after resizing — try a smaller one.");
    throw new Error(json?.error || "Upload failed.");
  }
  return json.url;
}

const EMPTY: Row = {
  collageUrls: [],
  coloursUrl: null,
  colourImages: {},
  sizeChartUrl: null,
  welcomeText: "",
  dirty: false,
  saving: false,
};

export default function WaImagesPage() {
  const [products, setProducts] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [colours, setColours] = useState<Record<string, string[]>>({});
  const [freeDelivery, setFreeDelivery] = useState<Record<string, string>>({}); // product → qty string
  const [loading, setLoading] = useState(true);
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [importingAll, setImportingAll] = useState(false);
  const failStreakRef = useRef(0); // consecutive action failures → detect deploy skew

  // A server action that 404s repeatedly means this TAB is running an old bundle
  // after a deploy (the action IDs changed). Reload ONCE to pick up the new
  // bundle; a 60s guard prevents a reload loop if the backend is genuinely down.
  function noteActionOk() {
    failStreakRef.current = 0;
  }
  function noteActionFail() {
    failStreakRef.current += 1;
    if (failStreakRef.current < 3) return;
    try {
      const KEY = "wa_images_reloaded_at";
      const last = Number(sessionStorage.getItem(KEY) || 0);
      if (Date.now() - last > 60_000) {
        sessionStorage.setItem(KEY, String(Date.now()));
        window.location.reload();
      }
    } catch {
      /* sessionStorage unavailable — skip the auto-reload */
    }
  }

  async function load() {
    setLoading(true);
    try {
      const d = await getWaImagesData();
      const map: Record<string, Row> = {};
      for (const p of d.products) map[p] = { ...EMPTY };
      for (const m of d.media) {
        map[m.product] = {
          collageUrls: m.collageUrls ?? [],
          coloursUrl: m.coloursUrl,
          colourImages: m.colourImages ?? {},
          sizeChartUrl: m.sizeChartUrl,
          welcomeText: m.welcomeText ?? "",
          dirty: false,
          saving: false,
        };
      }
      const fd: Record<string, string> = {};
      for (const p of d.products) {
        const q = d.freeDelivery?.[p];
        fd[p] = q != null && q > 0 ? String(q) : "";
      }
      setProducts(d.products);
      setRows(map);
      setColours(d.colours ?? {});
      setFreeDelivery(fd);
      noteActionOk();
    } catch {
      noteActionFail();
      toast.error("Failed to load");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function patch(product: string, next: Partial<Row>) {
    setRows((r) => ({ ...r, [product]: { ...(r[product] ?? EMPTY), ...next, dirty: true } }));
  }

  function appendCollage(product: string, urls: string[]) {
    setRows((r) => {
      const row = r[product] ?? EMPTY;
      return {
        ...r,
        [product]: { ...row, collageUrls: [...row.collageUrls, ...urls].slice(0, 10), dirty: true },
      };
    });
  }

  async function onUpload(product: string, slot: "collage" | "colours" | "chart", files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploadingKey(`${product}:${slot}`);
    const ok: string[] = [];
    let lastError = "";
    for (const f of Array.from(files)) {
      try {
        ok.push(await uploadFile(f));
      } catch (e) {
        lastError = e instanceof Error ? e.message : "Upload failed";
        console.error("[wa-images] upload failed:", lastError);
      }
    }
    if (ok.length) {
      if (slot === "collage") appendCollage(product, ok);
      else if (slot === "colours") patch(product, { coloursUrl: ok[ok.length - 1] });
      else patch(product, { sizeChartUrl: ok[ok.length - 1] });
    }
    const failed = files.length - ok.length;
    if (failed > 0) toast.error(`${failed} image(s) failed: ${lastError}`);
    else if (ok.length) toast.success(`Added ${ok.length} image${ok.length > 1 ? "s" : ""}`);
    setUploadingKey(null);
  }

  async function onUploadColour(product: string, colour: string, files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploadingKey(`${product}:colour:${colour}`);
    try {
      const url = await uploadFile(files[0]);
      setRows((r) => {
        const row = r[product] ?? EMPTY;
        return {
          ...r,
          [product]: { ...row, colourImages: { ...row.colourImages, [colour]: url }, dirty: true },
        };
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploadingKey(null);
    }
  }

  function removeColour(product: string, colour: string) {
    setRows((r) => {
      const row = r[product] ?? EMPTY;
      const next = { ...row.colourImages };
      delete next[colour];
      return { ...r, [product]: { ...row, colourImages: next, dirty: true } };
    });
  }

  async function importAll() {
    if (importingAll) return;
    setImportingAll(true);
    try {
      const r = await importAllCatalogImages();
      noteActionOk();
      if (r.ok) {
        toast.success(`Imported ${r.updated} product(s) from catalog${r.skipped ? ` · ${r.skipped} had no catalog images` : ""}`);
        await load();
      } else {
        toast.error(r.error, { duration: 6000 });
      }
    } catch {
      noteActionFail();
      toast.error("Import-all failed");
    } finally {
      setImportingAll(false);
    }
  }

  async function importFromCatalog(product: string) {
    setImportingKey(product);
    try {
      const r = await importCatalogImages(product);
      noteActionOk();
      if (r.ok) {
        const row = rows[product] ?? EMPTY;
        patch(product, {
          collageUrls: r.collageUrls.length ? r.collageUrls : row.collageUrls,
          colourImages: { ...row.colourImages, ...r.colourImages },
          sizeChartUrl: r.sizeChartUrl ?? row.sizeChartUrl,
        });
        toast.success(
          `Loaded from catalog: ${r.collageUrls.length} collage + ${Object.keys(r.colourImages).length} colour image(s). Review & Save.`
        );
      } else {
        toast.error(r.error, { duration: 6000 });
      }
    } catch {
      noteActionFail();
      toast.error("Import failed");
    } finally {
      setImportingKey(null);
    }
  }

  async function save(product: string) {
    const row = rows[product];
    if (!row) return;
    setRows((r) => ({ ...r, [product]: { ...row, saving: true } }));
    try {
      const res = await saveWaProductMedia({
        product,
        collageUrls: row.collageUrls,
        coloursUrl: row.coloursUrl,
        colourImages: row.colourImages,
        sizeChartUrl: row.sizeChartUrl,
        welcomeText: row.welcomeText,
      });
      // Persist the per-product free-delivery qty (stored on Products, not media).
      const fdRaw = (freeDelivery[product] ?? "").trim();
      await setProductFreeDeliveryQty(product, fdRaw === "" ? null : Number(fdRaw));
      noteActionOk();
      if (res.ok) {
        toast.success(`Saved ${product}`);
        setRows((r) => ({ ...r, [product]: { ...r[product], dirty: false, saving: false } }));
      } else {
        toast.error(res.error);
        setRows((r) => ({ ...r, [product]: { ...r[product], saving: false } }));
      }
    } catch {
      noteActionFail();
      toast.error("Failed to save");
      setRows((r) => ({ ...r, [product]: { ...r[product], saving: false } }));
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 text-gray-900 dark:text-white">
      <Toaster position="top-right" />

      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div className="bg-orange-100 dark:bg-orange-900/20 p-3 rounded-lg">
            <ImageIcon className="w-6 h-6 text-orange-600 dark:text-orange-400" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">WhatsApp Product Images</h1>
            <p className="text-sm text-gray-500">
              Images the bot sends per product. Stored on Supabase — not in the app.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={importAll}
            disabled={importingAll}
            title="Pull catalog images + size charts into bot media for every product (keeps curated ones)"
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-40 text-white transition text-sm"
          >
            <Images className="w-4 h-4" /> {importingAll ? "Importing…" : "Import all from catalog"}
          </button>
          <button
            onClick={load}
            className="flex items-center gap-2 px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition text-sm"
          >
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-gray-500">Loading…</p>
      ) : products.length === 0 ? (
        <div className="text-center py-12 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl">
          <ImageIcon className="w-10 h-10 text-gray-400 mx-auto mb-3" />
          <p className="text-gray-500">No products in the catalog yet.</p>
        </div>
      ) : (
        <div className="space-y-5 max-w-3xl">
          {products.map((product) => {
            const row = rows[product] ?? EMPTY;
            const empty =
              row.collageUrls.length === 0 && !row.coloursUrl && !row.sizeChartUrl;
            return (
              <div
                key={product}
                className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5"
              >
                <div className="flex items-center justify-between mb-4 gap-2">
                  <h2 className="font-semibold min-w-0 truncate">{product}</h2>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => importFromCatalog(product)}
                      disabled={importingKey === product || row.saving}
                      title="Pull this product's images + size chart from the storefront catalog"
                      className="border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 px-3 py-1.5 rounded-lg flex items-center gap-2 transition text-sm"
                    >
                      <Images className="w-4 h-4" />
                      {importingKey === product ? "Loading…" : "Import from catalog"}
                    </button>
                    <button
                      onClick={() => save(product)}
                      disabled={!row.dirty || row.saving}
                      className="bg-orange-600 hover:bg-orange-700 disabled:opacity-40 text-white px-3 py-1.5 rounded-lg flex items-center gap-2 transition text-sm"
                    >
                      <Save className="w-4 h-4" /> {row.saving ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>

                {/* Free delivery — per product (stored on Products). */}
                <div className="mb-4 pb-4 border-b border-gray-100 dark:border-gray-700/60">
                  <div className="flex items-center gap-2 mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
                    🚚 Free delivery at (qty)
                  </div>
                  <p className="text-xs text-gray-400 mb-2">
                    Buy this many of <b>{product}</b> → free delivery. Blank or 0 = paid delivery.
                  </p>
                  <input
                    value={freeDelivery[product] ?? ""}
                    onChange={(e) => {
                      const v = e.target.value.replace(/[^0-9]/g, "");
                      setFreeDelivery((f) => ({ ...f, [product]: v }));
                      patch(product, {});
                    }}
                    type="number"
                    min={0}
                    placeholder="e.g. 3"
                    className="w-32 px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-orange-500/40"
                  />
                </div>

                {/* Welcome message — first contact, before the collage + size chart. */}
                <div className="mb-4 pb-4 border-b border-gray-100 dark:border-gray-700/60">
                  <div className="flex items-center gap-2 mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
                    <MessageSquareText className="w-4 h-4" /> Welcome message
                  </div>
                  <p className="text-xs text-gray-400 mb-2">
                    Sent on first contact, before the collage + size chart. Leave blank to let the bot write
                    the opener.
                  </p>
                  <textarea
                    value={row.welcomeText}
                    onChange={(e) => patch(product, { welcomeText: e.target.value })}
                    rows={5}
                    placeholder="e.g. Thank you so much for choosing EssenceFit 🙌 …"
                    className="w-full px-3 py-2 text-sm rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 outline-none focus:ring-2 focus:ring-orange-500/40 whitespace-pre-wrap"
                  />
                  <p className="mt-2 text-[11px] text-gray-400">
                    After this, the bot always adds the common line:
                    <span className="block mt-1 italic text-gray-500 dark:text-gray-400 whitespace-pre-line">
                      {SIZE_ASK_PREVIEW}
                    </span>
                  </p>
                </div>

                {/* In-stock colours, live from the DB — what the colours image should cover. */}
                {(colours[product]?.length ?? 0) > 0 ? (
                  <div className="mb-4 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-gray-400">In-stock colours ({colours[product].length}):</span>
                    {colours[product].map((c) => (
                      <span
                        key={c}
                        className="px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mb-4 text-xs text-gray-400">No in-stock colours in the catalog right now.</p>
                )}

                {empty && (
                  <p className="text-xs text-gray-400 mb-4">
                    No images set — the bot uses the built-in default images for this product.
                  </p>
                )}

                {/* Collage — first send */}
                <Slot
                  icon={<Images className="w-4 h-4" />}
                  title="Collage images"
                  hint="Sent on first contact, and again when the customer asks for colours generally (the collage shows all colours). Multiple allowed."
                  busy={uploadingKey === `${product}:collage`}
                  multiple
                  onPick={(files) => onUpload(product, "collage", files)}
                >
                  {row.collageUrls.map((u, i) => (
                    <Thumb
                      key={u + i}
                      url={u}
                      onRemove={() =>
                        patch(product, { collageUrls: row.collageUrls.filter((_, j) => j !== i) })
                      }
                    />
                  ))}
                </Slot>

                {/* Per-colour images — specific-colour ask */}
                {(() => {
                  const colourList = [
                    ...new Set([...(colours[product] ?? []), ...Object.keys(row.colourImages)]),
                  ];
                  return (
                    <div className="mb-4 pb-4 border-b border-gray-100 dark:border-gray-700/60">
                      <div className="flex items-center gap-2 mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
                        <Palette className="w-4 h-4" /> Per-colour images
                      </div>
                      <p className="text-xs text-gray-400 mb-2">
                        One image per colour. Sent when the customer asks to see a SPECIFIC colour — e.g. “black
                        eke photo ekak ewanna” sends the Black image. Colours come from live stock.
                      </p>
                      {colourList.length === 0 ? (
                        <p className="text-xs text-gray-400">No in-stock colours to map right now.</p>
                      ) : (
                        <div className="flex flex-wrap gap-3">
                          {colourList.map((c) => (
                            <ColourSlot
                              key={c}
                              colour={c}
                              url={row.colourImages[c]}
                              busy={uploadingKey === `${product}:colour:${c}`}
                              onPick={(files) => onUploadColour(product, c, files)}
                              onRemove={() => removeColour(product, c)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Size chart */}
                <Slot
                  icon={<Ruler className="w-4 h-4" />}
                  title="Size chart"
                  hint="Sent on a size-chart request."
                  busy={uploadingKey === `${product}:chart`}
                  onPick={(files) => onUpload(product, "chart", files)}
                  last
                >
                  {row.sizeChartUrl && (
                    <Thumb url={row.sizeChartUrl} onRemove={() => patch(product, { sizeChartUrl: null })} />
                  )}
                </Slot>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Slot({
  icon,
  title,
  hint,
  busy,
  multiple,
  onPick,
  children,
  last,
}: {
  icon: React.ReactNode;
  title: string;
  hint: string;
  busy: boolean;
  multiple?: boolean;
  onPick: (files: FileList | null) => void;
  children?: React.ReactNode;
  last?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className={last ? "" : "mb-4 pb-4 border-b border-gray-100 dark:border-gray-700/60"}>
      <div className="flex items-center gap-2 mb-1 text-sm font-medium text-gray-700 dark:text-gray-200">
        {icon} {title}
      </div>
      <p className="text-xs text-gray-400 mb-2">{hint}</p>
      <div className="flex flex-wrap items-center gap-3">
        {children}
        <button
          onClick={() => ref.current?.click()}
          disabled={busy}
          className="w-24 h-24 rounded-lg border-2 border-dashed border-gray-300 dark:border-gray-600 flex flex-col items-center justify-center gap-1 text-gray-400 hover:border-orange-400 hover:text-orange-500 transition text-xs disabled:opacity-50"
        >
          <Upload className="w-5 h-5" />
          {busy ? "Uploading…" : "Upload"}
        </button>
        <input
          ref={ref}
          type="file"
          accept="image/*"
          multiple={multiple}
          className="hidden"
          onChange={(e) => {
            onPick(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

function ColourSlot({
  colour,
  url,
  busy,
  onPick,
  onRemove,
}: {
  colour: string;
  url?: string;
  busy: boolean;
  onPick: (files: FileList | null) => void;
  onRemove: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="w-24">
      <div className="text-[11px] text-gray-500 mb-1 truncate" title={colour}>
        {colour}
      </div>
      {url ? (
        <div className="relative w-24 h-24 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 group">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={colour} className="w-full h-full object-cover" />
          <button
            onClick={onRemove}
            className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition"
            title="Remove"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <button
          onClick={() => ref.current?.click()}
          disabled={busy}
          className="w-24 h-24 rounded-lg border-2 border-dashed border-gray-300 dark:border-gray-600 flex flex-col items-center justify-center gap-1 text-gray-400 hover:border-orange-400 hover:text-orange-500 transition text-xs disabled:opacity-50"
        >
          <Upload className="w-4 h-4" />
          {busy ? "…" : "Upload"}
        </button>
      )}
      <input
        ref={ref}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          onPick(e.target.files);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function Thumb({ url, onRemove }: { url: string; onRemove: () => void }) {
  return (
    <div className="relative w-24 h-24 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 group">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="" className="w-full h-full object-cover" />
      <button
        onClick={onRemove}
        className="absolute top-1 right-1 bg-black/60 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition"
        title="Remove"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
