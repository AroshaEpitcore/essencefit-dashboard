import { NextRequest, NextResponse } from "next/server";
import { runFollowups } from "@/lib/waFollowup";

/*
 * Cron endpoint for the free within-24h "did you order?" follow-up.
 * Scheduled in vercel.json (crons). Vercel adds `Authorization: Bearer
 * <CRON_SECRET>` when CRON_SECRET is set — we require it so the endpoint can't
 * be triggered by anyone. If CRON_SECRET isn't set, it runs unauthenticated
 * (set CRON_SECRET in Vercel to lock it down).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new NextResponse("Unauthorized", { status: 401 });
  }
  try {
    const result = await runFollowups();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[wa/followup] run failed:", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
