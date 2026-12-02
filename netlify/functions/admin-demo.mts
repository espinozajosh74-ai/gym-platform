import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore, getConfig } from "./_lib/tenant.mts";
import { zonedMs, ymdIn, dowOf, addDays } from "./_lib/time.mts";
import { bookingId, occKeyOf, type Booking, type Offering } from "./_lib/booking.mts";
import dist from "../../distribution.json";
import type { Config } from "@netlify/functions";

// Demo data so a brand-new gym can see the schedule, clients and reports working.
// Everything created here is tagged (demo clients use @demo.invalid addresses, ids start with demo_/off_demo_)
// so "clear" removes exactly that and never touches real data.
//   POST /api/admin/demo  { action: "load" | "clear" }
const NAMES = ["Alex Rivera", "Jordan Lee", "Sam Patel", "Taylor Brooks", "Morgan Diaz", "Casey Nguyen", "Riley Foster", "Jamie Cruz"];
const demoEmail = (i: number) => `demo.client${i + 1}@demo.invalid`;
const isDemoEmail = (e: string) => /@demo\.invalid$/i.test(e || "");

async function clearDemo() {
  let n = 0;
  for (const name of ["clients", "offerings", "bookings"]) {
    const s = tstore(name);
    const { blobs } = await s.list();
    for (const b of blobs) {
      const v: any = await s.get(b.key, { type: "json" }).catch(() => null);
      const demo = name === "clients" ? isDemoEmail(b.key) : name === "offerings" ? b.key.startsWith("off_demo_") : (v && isDemoEmail(v.clientEmail));
      if (demo) { await s.delete(b.key); n++; }
    }
  }
  return n;
}

export default async (req: Request) => {
  const a = await requireAccess(req, "settings");
  if (a instanceof Response) return a;
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  // Demo data exists for new installs only. It is disabled on an established business like our gym.
  if (!(dist as any).fresh) return json({ error: "Demo data is only available on new installs." }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (body.action === "clear") return json({ ok: true, removed: await clearDemo() });
  if (body.action !== "load") return json({ error: "Unknown action." }, { status: 400 });

  await clearDemo(); // reload = fresh, never duplicates
  const cfg = await getConfig();
  const tz = cfg.business.timezone;
  const clients = tstore("clients"), offs = tstore("offerings"), books = tstore("bookings");

  for (let i = 0; i < NAMES.length; i++) {
    await clients.setJSON(demoEmail(i), { email: demoEmail(i), name: NAMES[i], phone: "", status: "imported", createdAt: Date.now() - (i + 1) * 86400000 * 9, credits: [0, 1, 3, 5, 8, 10, 2, 6][i], creditsEverBought: true, demo: true });
  }

  // Weekly group/recovery offerings for any in-house class service (skip ones that link to another page).
  const svcs = cfg.booking.services.filter((s) => s.active && s.kind !== "pt" && !s.externalUrl);
  const created: Offering[] = [];
  svcs.forEach((s, si) => {
    [[1, "06:00"], [3, "17:30"], [5, "09:00"]].forEach(([dow, time], k) => {
      const id = `off_demo_${s.id}_${k}`;
      const o: Offering = { id, serviceId: s.id, label: s.name, dow: Number(dow) as number, time: String(time), capacity: s.capacity, trainerEmail: null, active: true };
      created.push(o);
    });
    void si;
  });
  for (const o of created) await offs.setJSON(o.id, o);

  // A few bookings over the next 10 days so the schedule, check-in and reports have something to show.
  const today = ymdIn(Date.now(), tz);
  let bk = 0;
  for (let d = 0; d < 10; d++) {
    const ymd = addDays(today, d);
    for (const o of created.filter((x) => x.dow === dowOf(ymd))) {
      const svc = cfg.booking.services.find((s) => s.id === o.serviceId)!;
      const st = zonedMs(ymd, o.time, tz);
      if (st < Date.now()) continue;
      const take = Math.min(o.capacity, 2 + ((d + bk) % 4));
      for (let k = 0; k < take; k++) {
        const ci = (d + k + bk) % NAMES.length, id = bookingId();
        const b: Booking = { id, serviceId: svc.id, serviceName: svc.name, kind: svc.kind, trainerEmail: null, offeringId: o.id, occKey: occKeyOf(o.id, ymd), sessionId: null, clientEmail: demoEmail(ci), clientName: NAMES[ci], startTime: st, endTime: st + svc.durationMin * 60000, status: "booked", creditsUsed: 0, paidCents: 0, paymentIntentId: null, source: "staff", createdAt: Date.now() };
        await books.setJSON(id, b); bk++;
      }
    }
  }
  return json({ ok: true, clients: NAMES.length, offerings: created.length, bookings: bk, note: created.length ? "" : "Add a group class or recovery service to see classes on the schedule." });
};
export const config: Config = { path: "/api/admin/demo" };
