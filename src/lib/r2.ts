import { AwsClient } from "aws4fetch";

/*
 * Cloudflare R2 object storage (S3-compatible) — replaces Supabase Storage for
 * images/files. R2 has FREE egress, so heavy WhatsApp + website image traffic
 * never hits a bandwidth cap (the 402 we got from Supabase). Objects are served
 * publicly via the bucket's public URL (R2.dev or a custom domain).
 *
 * Env (set in Vercel):
 *   R2_ACCOUNT_ID         — Cloudflare account id (the S3 endpoint subdomain)
 *   R2_ACCESS_KEY_ID      — R2 API token access key (Object Read & Write)
 *   R2_SECRET_ACCESS_KEY  — R2 API token secret
 *   R2_BUCKET             — bucket name, e.g. essencefit-images
 *   R2_PUBLIC_URL         — public base, e.g. https://pub-xxxx.r2.dev
 */

const ACCOUNT = process.env.R2_ACCOUNT_ID || "";
const AK = process.env.R2_ACCESS_KEY_ID || "";
const SK = process.env.R2_SECRET_ACCESS_KEY || "";
const BUCKET = process.env.R2_BUCKET || "";
const PUBLIC_BASE = (process.env.R2_PUBLIC_URL || "").replace(/\/$/, "");

export function r2Configured(): boolean {
  return !!(ACCOUNT && AK && SK && BUCKET && PUBLIC_BASE);
}

let client: AwsClient | null = null;
function r2(): AwsClient {
  if (!client) client = new AwsClient({ accessKeyId: AK, secretAccessKey: SK, service: "s3", region: "auto" });
  return client;
}

/** Upload bytes to R2 at `objectPath` (e.g. "products/uuid.webp"); returns the
 *  public URL. Throws on failure. */
export async function uploadToR2(
  objectPath: string,
  bytes: Buffer | Uint8Array,
  contentType: string
): Promise<string> {
  const endpoint = `https://${ACCOUNT}.r2.cloudflarestorage.com/${BUCKET}/${objectPath}`;
  const res = await r2().fetch(endpoint, {
    method: "PUT",
    body: new Uint8Array(bytes),
    headers: {
      "Content-Type": contentType,
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
  if (!res.ok) {
    throw new Error(`R2 put failed ${res.status}: ${await res.text().catch(() => "")}`);
  }
  return `${PUBLIC_BASE}/${objectPath}`;
}
