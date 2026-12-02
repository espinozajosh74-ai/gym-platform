import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Lets a signed-in trainer see how busy the gym is at the moment they're
// booking: every trainer's sessions in a time window, but only as anonymous
// start/end times (plus a flag for "this one is mine"). No client names,
// emails, or other trainers' identities ever leave this endpoint.
// Canceled sessions and no-shows don't count because they no longer hold a slot.
export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from"));
  const to = Number(url.searchParams.get("to"));
  if (!from || !to || to <= from) return json({ error: "Missing time range." }, { status: 400 });
  if (to - from > 32 * 24 * 60 * 60 * 1000) return json({ error: "Time range too large." }, { status: 400 });

  // Strong consistency so a session someone booked a moment ago is counted.
  const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const { blobs } = await store.list();
  const records = await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })));

  const slots = (records.filter(Boolean) as any[])
    .filter((s) => s.status !== "canceled" && s.status !== "no_show" && s.endTime > from && s.startTime < to)
    .map((s) => ({ startTime: s.startTime, endTime: s.endTime, mine: s.trainerEmail === session.email }))
    .sort((a, b) => a.startTime - b.startTime);

  return json({ slots });
};

export const config: Config = { path: "/api/sessions/capacity" };
