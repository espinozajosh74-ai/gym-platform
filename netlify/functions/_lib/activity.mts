import { tstore } from "./tenant.mts";
import { SESSIONS_STORE } from "./sessions.mts";
import { zonedMs } from "./time.mts";

// One place that answers "when did this person last train, and how often?"
// by combining every booking system the site has: trainer sessions, the new
// unified bookings, Longevity Lab small group, and Cold Plunge.

export type Activity = { email: string; lastAt: number; firstAt: number; count: number };

async function readAll(storeName: string): Promise<any[]> {
  const store = tstore(storeName);
  const { blobs } = await store.list();
  const out: any[] = [];
  for (const b of blobs) { const v = await store.get(b.key, { type: "json" }); if (v) out.push({ __key: b.key, v }); }
  return out;
}

export async function activityByClient(tz: string, now = Date.now()): Promise<Record<string, Activity>> {
  const map: Record<string, Activity> = {};
  const add = (email: string | null | undefined, at: number) => {
    if (!email || !at || at > now) return;
    const e = email.toLowerCase();
    const a = map[e] || (map[e] = { email: e, lastAt: 0, firstAt: Infinity, count: 0 });
    a.count++; if (at > a.lastAt) a.lastAt = at; if (at < a.firstAt) a.firstAt = at;
  };
  for (const { v } of await readAll(SESSIONS_STORE)) if (v.status === "completed") add(v.clientEmail, v.startTime);
  for (const { v } of await readAll("bookings")) if (v.status === "completed" || v.status === "checked_in" || (v.status === "booked" && v.endTime < now) || v.status === "late_canceled") add(v.clientEmail, v.startTime);
  for (const { __key, v } of await readAll("small-group-bookings")) {
    const date = (__key.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1];
    for (const b of Array.isArray(v) ? v : []) { const d = b.date || date; if (d) add(b.email, zonedMs(d, b.time || (__key.split("_")[1] || "08:00"), tz)); }
  }
  for (const { v } of await readAll("cold-plunge-bookings")) if (v?.date && v?.email) add(v.email, zonedMs(v.date, v.time || "08:00", tz));
  return map;
}
