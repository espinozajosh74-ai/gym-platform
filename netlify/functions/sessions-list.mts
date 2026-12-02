import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, getClientSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Works for either a trainer (sees sessions they're running) or a client
// (sees sessions booked under their email) — same pattern as the billing
// functions: check both session types since this endpoint serves both portals.
export default async (req: Request) => {
  const trainerSession = getSessionFromRequest(req);
  const clientSession = getClientSessionFromRequest(req);

  if (!trainerSession?.email && !clientSession?.email) {
    return json({ error: "Not signed in." }, { status: 401 });
  }

  const url = new URL(req.url);
  const from = Number(url.searchParams.get("from")) || Date.now() - 24 * 60 * 60 * 1000;
  const to = Number(url.searchParams.get("to")) || Date.now() + 30 * 24 * 60 * 60 * 1000;

  // Strong consistency: a trainer creating a session and immediately
  // reloading the schedule (or a client landing on their dashboard right
  // after) must see it. Netlify Blobs' default eventual-consistency mode
  // was observed serving a stale list/read that omitted sessions written
  // moments earlier — same class of bug fixed in billSession/billing.mts.
  const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const { blobs } = await store.list();

  const all = (
    await Promise.all(
      blobs.map(async (b) => {
        const record = await store.get(b.key, { type: "json" });
        return record;
      })
    )
  ).filter(Boolean);

  const filtered = all.filter((s: any) => {
    if (s.startTime < from || s.startTime > to) return false;
    if (trainerSession?.email) return s.trainerEmail === trainerSession.email;
    return s.clientEmail === clientSession!.email;
  });

  filtered.sort((a: any, b: any) => a.startTime - b.startTime);

  return json({ sessions: filtered });
};

export const config: Config = { path: "/api/sessions/list" };
