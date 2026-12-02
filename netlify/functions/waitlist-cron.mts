import { expireWaitlistOffers } from "./_lib/waitlist.mts";
import type { Config } from "@netlify/functions";

// Every 10 minutes: expire stale waitlist offers and pass the spot to the next person.
export default async () => new Response(JSON.stringify({ expired: await expireWaitlistOffers() }), { status: 200, headers: { "content-type": "application/json" } });
export const config: Config = { schedule: "*/10 * * * *" };
