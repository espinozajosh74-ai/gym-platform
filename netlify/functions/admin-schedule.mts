import { json } from "./_lib/auth.mts";
import { tstore, getConfig } from "./_lib/tenant.mts";
import { requireAccess } from "./_lib/roles.mts";
import { allOfferings, allBookings, createBooking, cancelBooking, bookingsInRange, type Booking, type Offering } from "./_lib/booking.mts";
import { cleanWindows } from "./trainer-availability.mts";
import { zonedMs, addDays } from "./_lib/time.mts";
import type { Config } from "@netlify/functions";

// Staff view of the booking system: recurring class offerings, trainer availability,
// the bookings list, and staff-side booking / cancel / no-show.
export default async (req: Request) => {
  const url = new URL(req.url);
  const sub = url.pathname.split("/").pop();
  const cfg = await getConfig();

  if (req.method === "GET") {
    const a = await requireAccess(req, "schedule");
    if (a instanceof Response) return a;
    if (sub === "offerings") return json({ offerings: await allOfferings(), services: cfg.booking.services });
    if (sub === "availability") {
      const store = tstore("availability");
      const { blobs } = await store.list();
      const tStore = tstore("trainers");
      const tb = await tStore.list();
      const trainers = (await Promise.all(tb.blobs.map((b) => tStore.get(b.key, { type: "json" })))).filter((t: any) => t && t.status === "active").map((t: any) => ({ email: t.email, name: t.name || t.email }));
      return json({ availability: (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean), trainers });
    }
    if (sub === "bookings") {
      const tz = cfg.business.timezone;
      const from = url.searchParams.get("from") || new Date().toLocaleDateString("en-CA", { timeZone: tz });
      const to = url.searchParams.get("to") || addDays(from, 14);
      return json({ bookings: (await bookingsInRange(zonedMs(from, "00:00", tz), zonedMs(addDays(to, 1), "00:00", tz))).sort((x, y) => x.startTime - y.startTime) });
    }
    return json({ error: "Not found." }, { status: 404 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const a = await requireAccess(req, "schedule.edit");
  if (a instanceof Response) return a;
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (sub === "offerings") {
    const store = tstore("offerings");
    if (body.action === "delete") { await store.delete(String(body.id)); return json({ ok: true }); }
    const svc = cfg.booking.services.find((s) => s.id === body.serviceId);
    if (!svc) return json({ error: "Pick a service." }, { status: 400 });
    const dow = Number(body.dow);
    if (!(dow >= 0 && dow <= 6) || !/^\d{2}:\d{2}$/.test(String(body.time || ""))) return json({ error: "Pick a weekday and time." }, { status: 400 });
    const id = body.id || "off_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const o: Offering = { id, serviceId: svc.id, label: String(body.label || svc.name).slice(0, 80), dow, time: body.time, capacity: Math.max(1, Math.min(200, Number(body.capacity) || svc.capacity)), trainerEmail: body.trainerEmail || null, active: body.active !== false, startDate: body.startDate || undefined, endDate: body.endDate || undefined };
    await store.setJSON(id, o);
    return json({ ok: true, offering: o });
  }
  if (sub === "availability") {
    const email = String(body.trainerEmail || "").toLowerCase();
    if (!email) return json({ error: "Trainer required." }, { status: 400 });
    const windows = cleanWindows(body.windows);
    await tstore("availability").setJSON(email, { trainerEmail: email, windows, updatedAt: Date.now() });
    return json({ ok: true, windows });
  }
  if (sub === "bookings") {
    if (body.action === "create") {
      const r = await createBooking({
        serviceId: String(body.serviceId || ""), startTime: Number(body.startTime), trainerEmail: body.trainerEmail || null, occKey: body.occKey || null,
        client: { email: String(body.clientEmail || ""), name: String(body.clientName || body.clientEmail || "") }, source: "staff",
        skipPayment: body.skipPayment !== false, skipRules: true, note: body.note ? String(body.note).slice(0, 300) : undefined,
      });
      return r.ok ? json({ ok: true, booking: r.booking }) : json({ error: r.error, code: r.code }, { status: r.status });
    }
    const b: Booking | null = await tstore("bookings").get(String(body.bookingId || ""), { type: "json" });
    if (!b) return json({ error: "Booking not found." }, { status: 404 });
    if (body.action === "cancel") return json({ ok: true, ...(await cancelBooking(b, a.email, { force: body.waivePolicy ? "refund" : undefined })) });
    if (body.action === "no_show") return json({ ok: true, ...(await cancelBooking(b, a.email, { kind: "no_show" })) });
    return json({ error: "Unknown action." }, { status: 400 });
  }
  return json({ error: "Not found." }, { status: 404 });
};
export const config: Config = { path: ["/api/admin/schedule/offerings", "/api/admin/schedule/availability", "/api/admin/schedule/bookings"] };
