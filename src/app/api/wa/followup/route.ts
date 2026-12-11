import { NextRequest, NextResponse } from "next/server";
import { runReviewFollowups } from "@/lib/waFollowup";

/* Hourly review follow-up to silent WhatsApp customers (see waFollowup.ts).
 *
 * Triggered by the Vercel Cron declared in vercel.json. Vercel automatically
 * sends `Authorization: Bearer <CRON_SECRET>` when the CRON_SECRET env var is
 * set, so we require it. If CRON_SECRET is unset (e.g. first deploy / local),
 * the route is open — but it only ever sends each customer a one-time in-window
 * nudge, so the blast radius is tiny. Set CRON_SECRET in Vercel to lock it down.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new NextResponse("Unauthorized", { status: 401 });
  }
  try {
    const result = await runReviewFollowups();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[wa/followup] run failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: "followup failed" }, { status: 500 });
  }
}
