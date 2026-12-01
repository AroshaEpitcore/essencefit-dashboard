"use server";

import { requireAdmin } from "@/lib/adminAuth";
import {
  listCampaigns,
  addCampaign,
  deleteCampaign,
  type WaCampaign,
} from "@/lib/waCampaigns";
import { getCatalogSummary } from "@/lib/waStock";

/* Admin: tell the WhatsApp bot which product's ad is running (today / this week /
   a range). The bot defaults new, signal-less chats to the active campaign. */

export async function getWaCampaignData(): Promise<{
  campaigns: WaCampaign[];
  products: string[];
}> {
  await requireAdmin();
  const [campaigns, catalog] = await Promise.all([listCampaigns(), getCatalogSummary()]);
  return { campaigns, products: catalog.map((c) => c.product) };
}

export async function addWaCampaign(input: {
  product: string;
  startsOn: string;
  endsOn: string;
  note?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireAdmin();
  const product = (input.product ?? "").trim();
  if (!product) return { ok: false, error: "Pick a product." };
  if (!input.startsOn || !input.endsOn) return { ok: false, error: "Pick a start and end date." };
  if (input.endsOn < input.startsOn) {
    return { ok: false, error: "End date can't be before the start date." };
  }
  await addCampaign({
    product,
    startsOn: input.startsOn,
    endsOn: input.endsOn,
    note: input.note?.trim() || null,
  });
  return { ok: true };
}

export async function deleteWaCampaign(id: string): Promise<{ ok: true }> {
  await requireAdmin();
  await deleteCampaign(id);
  return { ok: true };
}
