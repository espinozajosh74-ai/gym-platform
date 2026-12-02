import { getStore } from "@netlify/blobs";
import { resolveTrainerEmailFromToken, buildIcsFeed } from "./_lib/calendarFeed.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Public endpoint (no login cookie) — this is fundamentally how calendar
// subscription feeds work. Google Calendar, Apple Calendar, and Outlook all
// poll a plain HTTP GET URL on their own schedule with no way to attach a
// session cookie or auth header, so the long random token in the URL IS the
// credential here (same trust model as, e.g., Calendly's or Google's own
// "secret address" calendar feeds). That's why calendar-token.mts stores
// this as a separate rotatable secret rather than reusing the trainer's
// session cookie or password. A trainer can invalidate a leaked link at any
// time by regenerating it from the Trainer Portal.
export default async (req: Request) => {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") || "";

  const trainerEmail = await resolveTrainerEmailFromToken(token);
  if (!trainerEmail) {
    return new Response("Not found.", { status: 404 });
  }

  // A generous window: recent history (30 days back) through far enough
  // ahead (180 days) to cover any weekly-repeat series a trainer has set up.
  const from = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const to = Date.now() + 180 * 24 * 60 * 60 * 1000;

  const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const { blobs } = await store.list();
  const all = (
    await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))
  ).filter(Boolean) as any[];

  const sessions = all
    .filter((s) => s.trainerEmail === trainerEmail && s.startTime >= from && s.startTime <= to)
    .sort((a, b) => a.startTime - b.startTime);

  const ics = buildIcsFeed(trainerEmail, sessions);

  return new Response(ics, {
    status: 200,
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": "inline; filename=gym-sessions.ics",
      // Calendar apps re-poll this URL on their own interval regardless of
      // caching headers, but a short cache still avoids hammering Blobs if
      // a client re-fetches aggressively.
      "cache-control": "public, max-age=300",
    },
  });
};

export const config: Config = { path: "/api/trainers/calendar.ics" };
