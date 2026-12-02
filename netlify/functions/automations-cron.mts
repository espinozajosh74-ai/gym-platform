import { runAutomations } from "./_lib/automations.mts";
import { expireWaitlistOffers } from "./_lib/waitlist.mts";
import type { Config } from "@netlify/functions";

// Daily at 6pm UTC (late morning Pacific): marketing automations + referral rewards.
// Also sweeps expired waitlist offers so a spot always moves on.
export default async () => {
  const summary = await runAutomations();
  const expired = await expireWaitlistOffers();
  return new Response(JSON.stringify({ summary, expired }), { status: 200, headers: { "content-type": "application/json" } });
};
export const config: Config = { schedule: "0 18 * * *" };
