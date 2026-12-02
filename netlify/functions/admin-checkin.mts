import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore, getConfig } from "./_lib/tenant.mts";
import { allBookings, createBooking, type Booking } from "./_lib/booking.mts";
import { clientCode } from "./_lib/clientTools.mts";
import { getCredits, adjustCredits } from "./_lib/credits.mts";
import { hasAcceptedCurrentWaiver } from "./_lib/waiver.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import { zonedMs, ymdIn, addDays } from "./_lib/time.mts";
import type { Config } from "@netlify/functions";

// Front desk / kiosk check-in. Search by name, email, phone or the client's 6-letter
// code, see everything staff need at a glance (waiver, membership, credits, payment
// problems, today's bookings), then confirm. Walk-ins can be checked in too.

async function findClients(q: string): Promise<any[]> {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [];
  const store = tstore("clients");
  const { blobs } = await store.list();
  const out: any[] = [];
  for (const b of blobs) {
    const c: any = await store.get(b.key, { type: "json" });
    if (!c || c.status !== "active") continue;
    const digits = needle.replace(/\D/g, "");
    if (String(c.email).toLowerCase().includes(needle) || String(c.name || "").toLowerCase().includes(needle) || (digits.length >= 4 && String(c.phone || "").replace(/\D/g, "").includes(digits)) || clientCode(c.email).toLowerCase() === needle) out.push(c);
    if (out.length >= 8) break;
  }
  return out;
}

async function profile(c: any, now: number, tz: string) {
  const today = ymdIn(now, tz);
  const from = zonedMs(today, "00:00", tz), to = zonedMs(addDays(today, 1), "00:00", tz);
  const bookings = (await allBookings()).filter((b) => b.clientEmail === c.email && b.startTime >= from - 3600000 && b.startTime < to && ["booked", "checked_in"].includes(b.status));
  const sStore = tstore(SESSIONS_STORE);
  const { blobs } = await sStore.list();
  const sessions: any[] = [];
  for (const bl of blobs) { const s: any = await sStore.get(bl.key, { type: "json" }); if (s && s.clientEmail === c.email && s.status === "scheduled" && s.startTime >= from && s.startTime < to && !bookings.some((b) => b.sessionId === s.id)) sessions.push(s); }
  const memberships = [["Personal Training", c.membershipStatus], ["Cold Plunge", c.coldPlungeStatus], ["Contrast Therapy", c.contrastTherapyStatus], ["Longevity Lab", c.smallGroupStatus], ["Nutrition", c.nutritionStatus]].filter(([, s]) => s && s !== "none").map(([n, s]) => ({ name: n, status: s }));
  const alerts: string[] = [];
  if (c.paymentFailed) alerts.push("Payment failed: ask them to update their card");
  if (!(await hasAcceptedCurrentWaiver(c.email).catch(() => true))) alerts.push("Waiver not signed");
  if (!c.intakeCompletedAt) alerts.push("Intake form not completed");
  if (c.checkinNote) alerts.push("Note: " + c.checkinNote);
  return { email: c.email, name: c.name, phone: c.phone || "", credits: await getCredits(c.email), memberships, alerts, today: [...bookings.map((b) => ({ kind: "booking", id: b.id, title: b.serviceName, startTime: b.startTime, status: b.status, trainer: b.trainerName || null })), ...sessions.map((s) => ({ kind: "session", id: s.id, title: "Training session", startTime: s.startTime, status: "booked", trainer: s.trainerEmail }))].sort((x, y) => x.startTime - y.startTime) };
}

export default async (req: Request) => {
  const a = await requireAccess(req, "checkin");
  if (a instanceof Response) return a;
  const cfg = await getConfig();
  const tz = cfg.business.timezone;
  const now = Date.now();
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams.get("q") || "";
    const clients = await findClients(q);
    return json({ results: await Promise.all(clients.map((c) => profile(c, now, tz))) });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const email = String(body.email || "").toLowerCase();
  const client: any = await tstore("clients").get(email, { type: "json" });
  if (!client) return json({ error: "Client not found." }, { status: 404 });
  const log = tstore("checkins");
  const entry = (extra: any) => ({ id: "ci_" + now.toString(36) + Math.random().toString(36).slice(2, 5), at: now, email, name: client.name, staff: a.email, ...extra });

  if (body.action === "booking") {
    const b: Booking | null = await tstore("bookings").get(String(body.bookingId || ""), { type: "json" });
    if (!b || b.clientEmail !== email) return json({ error: "Booking not found." }, { status: 404 });
    b.status = "checked_in"; b.checkedInAt = now;
    await tstore("bookings").setJSON(b.id, b);
    await log.setJSON(`${String(9999999999999 - now).padStart(13, "0")}-${email}`, entry({ kind: "booking", ref: b.id, title: b.serviceName }));
    return json({ ok: true });
  }
  if (body.action === "session") {
    const sStore = tstore(SESSIONS_STORE);
    const s: any = await sStore.get(String(body.sessionId || ""), { type: "json" });
    if (!s || s.clientEmail !== email) return json({ error: "Session not found." }, { status: 404 });
    await log.setJSON(`${String(9999999999999 - now).padStart(13, "0")}-${email}`, entry({ kind: "session", ref: s.id, title: "Training session" }));
    return json({ ok: true });
  }
  if (body.action === "walkin") {
    // Walk-in visit: optionally spend one credit.
    if (body.useCredit) { const r = await adjustCredits(email, -1, "Walk-in visit", "", a.email); if (!r.ok) return json({ error: "No credits left on this account." }, { status: 400 }); }
    await log.setJSON(`${String(9999999999999 - now).padStart(13, "0")}-${email}`, entry({ kind: "walkin", title: "Walk-in", usedCredit: !!body.useCredit }));
    return json({ ok: true, credits: await getCredits(email) });
  }
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: "/api/admin/checkin" };
