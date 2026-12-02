import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { tstore } from "./_lib/tenant.mts";
import { hmToMin } from "./_lib/time.mts";
import type { Config } from "@netlify/functions";

// Trainer sets the weekly windows when clients may self-book them.
// Empty = not bookable online (the default, so nobody appears unless they opt in).
export function cleanWindows(raw: any): { dow: number; start: string; end: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { dow: number; start: string; end: string }[] = [];
  for (const w of raw.slice(0, 40)) {
    const dow = Number(w?.dow), start = String(w?.start || ""), end = String(w?.end || "");
    if (!(dow >= 0 && dow <= 6) || !/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) continue;
    if (hmToMin(end) <= hmToMin(start)) continue;
    out.push({ dow, start, end });
  }
  return out;
}

export default async (req: Request) => {
  const s = getSessionFromRequest(req);
  if (!s?.email) return json({ error: "Not signed in." }, { status: 401 });
  const store = tstore("availability");
  if (req.method === "GET") {
    const a: any = await store.get(s.email, { type: "json" });
    return json({ windows: a?.windows || [] });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const windows = cleanWindows(body?.windows);
  await store.setJSON(s.email, { trainerEmail: s.email, windows, updatedAt: Date.now() });
  return json({ ok: true, windows });
};
export const config: Config = { path: "/api/trainers/availability" };
