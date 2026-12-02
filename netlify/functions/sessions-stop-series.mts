import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { RECURRING_SERIES_STORE } from "./_lib/recurringSeries.mts";
import type { Config } from "@netlify/functions";

// Trainer-only. Stops a "Forever" series from auto-renewing — sets
// active:false so the cron's topUpForeverSeries() skips it from here on.
// Deliberately does NOT cancel the sessions already materialized (up to
// ~6 months' worth may already exist): those stay on the schedule exactly
// as if they'd been booked individually, and the trainer cancels any they
// don't want the normal way (Cancel button per session). This mirrors how
// "stop a subscription" works elsewhere in the app — access already paid
// for / already scheduled isn't clawed back, it just stops renewing.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const seriesId = body?.seriesId;
  if (!seriesId) return json({ error: "Invalid request." }, { status: 400 });

  const store = getStore({ name: RECURRING_SERIES_STORE, consistency: "strong" });
  const series = await store.get(seriesId, { type: "json" });
  if (!series || series.trainerEmail !== session.email) {
    return json({ error: "Series not found." }, { status: 404 });
  }

  series.active = false;
  await store.setJSON(seriesId, series);

  return json({ ok: true });
};

export const config: Config = { path: "/api/sessions/stop-series" };
