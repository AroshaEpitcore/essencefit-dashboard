import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { uploadToR2, r2Configured } from "@/lib/r2";

// Object storage on Cloudflare R2 (serverless filesystems are read-only, so we
// can't write to public/uploads in production). R2 has FREE egress — no bandwidth
// cap — so it replaced Supabase Storage. We return the public R2 URL.

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "application/pdf": "pdf",
};
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const DOC_TYPES = new Set(["application/pdf"]);
const MAX_IMAGE = 5 * 1024 * 1024; // 5MB
const MAX_VIDEO = 60 * 1024 * 1024; // 60MB
const MAX_DESIGN = 25 * 1024 * 1024; // 25MB — customer DTF artwork (image or PDF)
const SAFE_FOLDERS = new Set(["products", "categories", "slips", "store", "hero", "designs", "reviews", "gallery", "feedback", "wa", "misc"]);

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const file = form.get("file");
    const folderRaw = String(form.get("folder") || "misc");
    const folder = SAFE_FOLDERS.has(folderRaw) ? folderRaw : "misc";

    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No file provided." }, { status: 400 });
    }

    const blob = file as File;
    const isImage = IMAGE_TYPES.has(blob.type);
    const isVideo = VIDEO_TYPES.has(blob.type);
    const isDoc = DOC_TYPES.has(blob.type);
    // PDFs are only accepted into the design-upload folder.
    const docAllowed = isDoc && folder === "designs";

    if (!isImage && !isVideo && !docAllowed) {
      return NextResponse.json(
        {
          error:
            folder === "designs"
              ? "Unsupported file type. Use JPG, PNG, WEBP, GIF or PDF."
              : "Unsupported file type. Use JPG, PNG, WEBP, GIF or MP4/WEBM.",
        },
        { status: 415 }
      );
    }

    // Design uploads (image or PDF) get a larger cap.
    const limit = folder === "designs" ? MAX_DESIGN : isVideo ? MAX_VIDEO : MAX_IMAGE;
    if (blob.size > limit) {
      const mb = folder === "designs" ? "25MB" : isVideo ? "60MB" : "5MB";
      return NextResponse.json({ error: `File too large (max ${mb}).` }, { status: 413 });
    }

    if (!r2Configured()) {
      console.error("[upload] missing R2_* env vars");
      return NextResponse.json({ error: "Upload not configured." }, { status: 500 });
    }

    let ext = EXT[blob.type] || "bin";
    let contentType = blob.type || "application/octet-stream";
    let bytes: Buffer = Buffer.from(await blob.arrayBuffer());

    // Compress + resize photos to curb Supabase storage/bandwidth usage. Convert
    // to WebP (≈5–10× smaller) and cap the long edge at 1600px — plenty for the
    // website and WhatsApp. SKIP: `designs` (DTF print artwork needs full
    // resolution) and GIFs (would lose animation). Falls back to the original
    // bytes on any sharp error, so a bad image can never fail the upload.
    const compressible = isImage && folder !== "designs" && blob.type !== "image/gif";
    if (compressible) {
      try {
        const out = await sharp(bytes)
          .rotate() // respect EXIF orientation before stripping metadata
          .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer();
        bytes = out;
        ext = "webp";
        contentType = "image/webp";
      } catch (err) {
        console.error("[upload] image compression failed, using original:", err);
      }
    }

    const objectPath = `${folder}/${crypto.randomUUID()}.${ext}`;

    let url: string;
    try {
      url = await uploadToR2(objectPath, bytes, contentType);
    } catch (err) {
      console.error("[upload] R2 put failed:", err);
      return NextResponse.json({ error: "Upload failed." }, { status: 500 });
    }

    const kind = isVideo ? "video" : isDoc ? "pdf" : "image";
    return NextResponse.json({ url, kind });
  } catch (err) {
    console.error("[upload] failed:", err);
    return NextResponse.json({ error: "Upload failed." }, { status: 500 });
  }
}
