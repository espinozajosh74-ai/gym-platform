import { getClientSessionFromRequest, json } from "./_lib/auth.mts";
import { tstore, getConfig } from "./_lib/tenant.mts";
import { createBooking, cancelBooking, allBookings, type Booking } from "./_lib/booking.mts";
import { joinWaitlist, leaveWaitlist, findOfferByToken, markClaimed } from "./_lib/waitlist.mts";
import { getCredits } from "./_lib/credits.mts";
import type { Config } from "@netlify/functions";

// Signed-in client: book, cancel, join/leave waitlist, claim a waitlist offer, see my schedule.
export default async (req: Request) => {
  const s = getClientSessionFromRequest(req);
  if (!s?.email) return json({ error: "Please sign in to book." }, { status: 401 });
  const client: any = await tstore("clients").get(s.email, { type: "json" });
  if (!client || client.status !== "active") return json({ error: "Please sign in to book." }, { status: 401 });
  const cfg = await getConfig();
  const url = new URL(req.url);
  const action = url.pathname.split("/").pop();

  if (action === "mine") {
    const mine = (await allBookings()).filter((b) => b.clientEmail === client.email).sort((a, b) => a.startTime - b.startTime);
    const wl = tstore("waitlist");
    const { blobs } = await wl.list();
    const waiting = (await Promise.all(blobs.map((b) => wl.get(b.key, { type: "json" })))).filter((r: any) => r && r.clientEmail === client.email && (r.status === "waiting" || r.status === "offered"));
    const now = Date.now();
    return json({
      credits: await getCredits(client.email), clientPays: cfg.booking.clientPays,
      upcoming: mine.filter((b) => b.startTime > now && (b.status === "booked" || b.status === "checked_in")),
      past: mine.filter((b) => b.startTime <= now || !["booked", "checked_in"].includes(b.status)).reverse().slice(0, 30),
      waitlist: waiting, lateCancelWindowMinutes: cfg.cancellation.lateCancelWindowMinutes,
    });
  }

  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const who = { email: client.email, name: client.name || client.email };

  if (action === "create") {
    const r = await createBooking({ serviceId: String(body.serviceId || ""), startTime: Number(body.startTime), trainerEmail: body.trainerEmail || null, occKey: body.occKey || null, client: who, source: "client" });
    return r.ok ? json({ ok: true, booking: r.booking }) : json({ error: r.error, code: r.code }, { status: r.status });
  }
  if (action === "cancel") {
    const b: Booking | null = await tstore("bookings").get(String(body.bookingId || ""), { type: "json" });
    if (!b || b.clientEmail !== client.email) return json({ error: "Booking not found." }, { status: 404 });
    if (b.status !== "booked") return json({ error: "That booking can't be canceled." }, { status: 400 });
    if (b.startTime < Date.now()) return json({ error: "That session already started." }, { status: 400 });
    const o = await cancelBooking(b, client.email);
    const msg = o.forfeited
      ? (b.creditsUsed ? "Canceled. It was inside the late window, so this session counts as used." : "Canceled. It was inside the late window, so this session counts as used.")
      : o.refunded === "credit" ? "Canceled. Your session credit was returned." : o.refunded === "card" ? "Canceled. Your payment is being refunded." : "Canceled.";
    return json({ ok: true, late: o.late, forfeited: o.forfeited, refunded: o.refunded, message: msg });
  }
  if (action === "waitlist-join") {
    const r = await joinWaitlist({ occKey: String(body.occKey || ""), serviceId: String(body.serviceId || ""), startTime: Number(body.startTime), clientEmail: client.email, clientName: who.name, phone: client.phone });
    return r.ok ? json({ ok: true, position: r.position }) : json({ error: r.error }, { status: 400 });
  }
  if (action === "waitlist-leave") { await leaveWaitlist(String(body.occKey || ""), client.email); return json({ ok: true }); }
  if (action === "claim") {
    const offer = await findOfferByToken(String(body.token || ""));
    if (!offer || offer.clientEmail !== client.email) return json({ error: "That offer has expired or isn't yours." }, { status: 400 });
    const occ = offer.occKey, offeringId = occ.split("@")[0];
    const r = await createBooking({ serviceId: offer.serviceId, startTime: offer.startTime, occKey: occ, client: who, source: "waitlist", skipRules: true });
    if (!r.ok) return json({ error: r.error, code: r.code }, { status: r.status });
    await markClaimed(offer);
    return json({ ok: true, booking: r.booking, offeringId });
  }
  return json({ error: "Unknown action." }, { status: 404 });
};
export const config: Config = { path: ["/api/book/create", "/api/book/cancel", "/api/book/mine", "/api/book/waitlist-join", "/api/book/waitlist-leave", "/api/book/claim"] };
