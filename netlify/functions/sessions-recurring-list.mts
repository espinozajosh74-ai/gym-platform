import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { RECURRING_SERIES_STORE } from "./_lib/recurringSeries.mts";
import type { Config } from "@netlify/functions";

// Trainer-only. Returns this trainer's active "Forever" recurring series, so
// the Schedule page can show a "Stop Repeating" action on sessions that
// belong to one (finite weekly repeats, e.g. "6 weeks", don't get a series
// record at all — only Forever bookings do, since only they need an ongoing
// watermark for the cron to extend).
export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore({ name: RECURRING_SERIES_STORE, consistency: "strong" });
  const { blobs } = await store.list();

  const all = (
    await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))
  ).filter(Boolean) as any[];

  const series = all.filter((s) => s.trainerEmail === session.email && s.active);

  return json({ series });
};

export const config: Config = { path: "/api/sessions/recurring-series" };
