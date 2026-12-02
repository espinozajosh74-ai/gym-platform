import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { getCalendarToken, regenerateCalendarToken } from "./_lib/calendarFeed.mts";
import type { Config } from "@netlify/functions";

// Trainer-only. GET returns the trainer's existing calendar subscribe URL
// (or null if they've never generated one). POST (re)generates it — used
// both for first-time setup and for rotating the link if it ever leaks,
// since anyone with the URL can read that trainer's schedule (see
// calendar.ics's own comment on why it can't require a login cookie).
function subscribeUrl(req: Request, token: string): string {
  const url = new URL(req.url);
  return `${url.protocol}//${url.host}/api/trainers/calendar.ics?token=${token}`;
}

export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  if (req.method === "GET") {
    const token = await getCalendarToken(session.email);
    return json({ url: token ? subscribeUrl(req, token) : null });
  }

  if (req.method === "POST") {
    try {
      const token = await regenerateCalendarToken(session.email);
      return json({ url: subscribeUrl(req, token) });
    } catch (err: any) {
      return json({ error: err?.message || "Could not create a calendar link." }, { status: 400 });
    }
  }

  return new Response("Method not allowed", { status: 405 });
};

export const config: Config = { path: "/api/trainers/calendar-token" };
