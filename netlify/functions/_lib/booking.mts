import { tstore, getConfig, type TenantConfig, type ServiceDef } from "./tenant.mts";
import { zonedMs, ymdIn, dowOf, addDays, hmToMin, minToHm, friendly } from "./time.mts";
import { adjustCredits, getCredits } from "./credits.mts";
import { SESSIONS_STORE, cancelSessionAndBill, type SessionRecord } from "./sessions.mts";
import { getStripe, amountWithCardSurcharge } from "./stripe.mts";
import { sendEmail } from "./mailer.mts";

// ---------------------------------------------------------------------------
// Unified self-booking engine.
//  - One-on-one ("pt"): built from each trainer's weekly availability windows.
//    Booking creates a normal session record so the trainer's calendar, Google
//    sync, auto-billing and voucher rules all keep working unchanged.
//  - Group / recovery ("class", "recovery"): built from recurring "offerings"
//    (weekday + time + capacity). Capacity is enforced; a full class can take
//    a waitlist (see waitlist.mts).
// ---------------------------------------------------------------------------

export type Availability = { trainerEmail: string; windows: { dow: number; start: string; end: string }[]; updatedAt: number };
export type Offering = {
  id: string; serviceId: string; label: string; dow: number; time: string; capacity: number;
  trainerEmail: string | null; active: boolean; startDate?: string; endDate?: string;
};
export type BookingStatus = "booked" | "checked_in" | "completed" | "canceled" | "late_canceled" | "no_show";
export type Booking = {
  id: string; serviceId: string; serviceName: string; kind: ServiceDef["kind"];
  trainerEmail: string | null; trainerName?: string | null; offeringId: string | null; occKey: string | null; sessionId: string | null;
  clientEmail: string; clientName: string; startTime: number; endTime: number;
  status: BookingStatus; creditsUsed: number; paidCents: number; paymentIntentId: string | null;
  source: "client" | "staff" | "waitlist"; createdAt: number; checkedInAt?: number; canceledAt?: number; forfeited?: boolean; note?: string; creditOwner?: string;
};

const ACTIVE: BookingStatus[] = ["booked", "checked_in"];
export const bookingId = () => "bk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
export const occKeyOf = (offeringId: string, ymd: string) => `${offeringId}@${ymd}`;

export function serviceById(cfg: TenantConfig, id: string): ServiceDef | null {
  return cfg.booking.services.find((s) => s.id === id && s.active) || null;
}

async function loadAll<T>(storeName: string): Promise<T[]> {
  const store = tstore(storeName);
  const { blobs } = await store.list();
  return (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as T[];
}

export async function allBookings(): Promise<Booking[]> { return loadAll<Booking>("bookings"); }
export async function allOfferings(): Promise<Offering[]> { return loadAll<Offering>("offerings"); }

export async function bookingsInRange(fromMs: number, toMs: number): Promise<Booking[]> {
  return (await allBookings()).filter((b) => b.startTime >= fromMs && b.startTime <= toMs);
}

// ---------- slots ----------

export type Slot = {
  kind: "pt" | "occurrence"; serviceId: string; trainerEmail: string | null; trainerName: string | null;
  offeringId: string | null; occKey: string | null; startTime: number; endTime: number;
  capacity: number; taken: number; spotsLeft: number; waitlistCount?: number;
};

async function trainerDirectory(): Promise<Record<string, { name: string; status: string }>> {
  const store = tstore("trainers");
  const { blobs } = await store.list();
  const out: Record<string, any> = {};
  await Promise.all(blobs.map(async (b) => { const t: any = await store.get(b.key, { type: "json" }); if (t?.email) out[t.email] = { name: t.name || t.email, status: t.status }; }));
  return out;
}

async function trainerSessionsInRange(fromMs: number, toMs: number): Promise<SessionRecord[]> {
  const store = tstore(SESSIONS_STORE);
  const { blobs } = await store.list();
  const rows = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as SessionRecord[];
  return rows.filter((s) => s.status === "scheduled" && s.endTime > fromMs && s.startTime < toMs);
}

export async function listSlots(opts: { serviceId: string; fromYmd?: string; days?: number; trainerEmail?: string }): Promise<{ slots: Slot[]; service: ServiceDef | null }> {
  const cfg = await getConfig();
  const service = serviceById(cfg, opts.serviceId);
  if (!service) return { slots: [], service: null };
  const tz = cfg.business.timezone;
  const now = Date.now();
  const earliest = now + cfg.booking.minNoticeMinutes * 60000;
  const today = ymdIn(now, tz);
  const from = opts.fromYmd && opts.fromYmd >= today ? opts.fromYmd : today;
  const days = Math.min(opts.days || cfg.booking.windowDays, cfg.booking.windowDays);
  const toYmd = addDays(from, days - 1);
  const fromMs = zonedMs(from, "00:00", tz), toMs = zonedMs(addDays(toYmd, 1), "00:00", tz);
  const bookings = (await allBookings()).filter((b) => ACTIVE.includes(b.status) && b.endTime > fromMs && b.startTime < toMs);
  const slots: Slot[] = [];

  if (service.kind === "pt") {
    const avail = (await loadAll<Availability>("availability")).filter((a) => !opts.trainerEmail || a.trainerEmail === opts.trainerEmail);
    const dir = await trainerDirectory();
    const sessions = await trainerSessionsInRange(fromMs, toMs);
    const step = Math.max(15, cfg.booking.slotStepMinutes);
    for (const a of avail) {
      const t = dir[a.trainerEmail];
      if (!t || t.status !== "active") continue;
      const busy = [
        ...sessions.filter((s) => s.trainerEmail === a.trainerEmail).map((s) => [s.startTime, s.endTime]),
        ...bookings.filter((b) => b.trainerEmail === a.trainerEmail).map((b) => [b.startTime, b.endTime]),
      ];
      for (let i = 0; i < days; i++) {
        const ymd = addDays(from, i);
        for (const w of a.windows.filter((x) => x.dow === dowOf(ymd))) {
          for (let m = hmToMin(w.start); m + service.durationMin <= hmToMin(w.end); m += step) {
            const st = zonedMs(ymd, minToHm(m), tz), en = st + service.durationMin * 60000;
            if (st < earliest) continue;
            if (busy.some(([bs, be]) => st < be && en > bs)) continue;
            slots.push({ kind: "pt", serviceId: service.id, trainerEmail: a.trainerEmail, trainerName: t.name, offeringId: null, occKey: null, startTime: st, endTime: en, capacity: 1, taken: 0, spotsLeft: 1 });
          }
        }
      }
    }
  } else {
    const offerings = (await allOfferings()).filter((o) => o.active && o.serviceId === service.id);
    const dir = await trainerDirectory();
    const wl = cfg.booking.waitlistEnabled ? await loadAll<any>("waitlist") : [];
    for (const o of offerings) {
      for (let i = 0; i < days; i++) {
        const ymd = addDays(from, i);
        if (dowOf(ymd) !== o.dow) continue;
        if ((o.startDate && ymd < o.startDate) || (o.endDate && ymd > o.endDate)) continue;
        const st = zonedMs(ymd, o.time, tz), en = st + service.durationMin * 60000;
        if (st < earliest) continue;
        const key = occKeyOf(o.id, ymd);
        const taken = bookings.filter((b) => b.occKey === key).length;
        const cap = o.capacity || service.capacity;
        slots.push({
          kind: "occurrence", serviceId: service.id, trainerEmail: o.trainerEmail, trainerName: o.trainerEmail ? dir[o.trainerEmail]?.name || null : null,
          offeringId: o.id, occKey: key, startTime: st, endTime: en, capacity: cap, taken, spotsLeft: Math.max(0, cap - taken),
          waitlistCount: wl.filter((w: any) => w.occKey === key && (w.status === "waiting" || w.status === "offered")).length,
        });
      }
    }
  }
  slots.sort((a, b) => a.startTime - b.startTime);
  return { slots, service };
}

// ---------- booking ----------

type Who = { email: string; name: string };
export type BookResult = { ok: true; booking: Booking } | { ok: false; error: string; code?: string; status: number };

async function payForBooking(cfg: TenantConfig, client: any, service: ServiceDef, bookingRef: string): Promise<{ ok: true; creditsUsed: number; paidCents: number; paymentIntentId: string | null } | { ok: false; error: string; code: string; status: number }> {
  const mode = cfg.booking.clientPays;
  if (mode === "none") return { ok: true, creditsUsed: 0, paidCents: 0, paymentIntentId: null };
  const cost = service.creditCost || 1;
  if ((client.credits || 0) >= cost) {
    const r = await adjustCredits(client.email, -cost, `Booked ${service.name}`, bookingRef, client.email);
    if (r.ok) return { ok: true, creditsUsed: cost, paidCents: 0, paymentIntentId: null };
  }
  // Household: a family member can use the household head's credits.
  if (client.householdHead && client.householdHead !== client.email) {
    const r = await adjustCredits(client.householdHead, -cost, `Booked ${service.name} for ${client.name || client.email}`, bookingRef, client.email);
    if (r.ok) return { ok: true, creditsUsed: cost, paidCents: 0, paymentIntentId: null, creditOwner: client.householdHead } as any;
  }
  if (mode === "credits_or_card" && client.stripeCustomerId && client.stripePaymentMethodId) {
    try {
      const amount = amountWithCardSurcharge(service.priceCents, client.paymentMethodType);
      const pi = await getStripe().paymentIntents.create({
        amount, currency: "usd", customer: client.stripeCustomerId, payment_method: client.stripePaymentMethodId,
        payment_method_types: [client.paymentMethodType === "us_bank_account" ? "us_bank_account" : "card"],
        off_session: true, confirm: true, description: `${service.name} — ${client.name || client.email}`,
        metadata: { kind: "client_booking", bookingId: bookingRef, clientEmail: client.email },
      });
      if (pi.status === "succeeded" || pi.status === "processing") return { ok: true, creditsUsed: 0, paidCents: amount, paymentIntentId: pi.id };
      return { ok: false, error: "Your card needs attention before you can book.", code: "payment_failed", status: 402 };
    } catch (e: any) {
      return { ok: false, error: e?.message || "Payment failed.", code: "payment_failed", status: 402 };
    }
  }
  return { ok: false, error: "You need a session credit or a card on file to book this.", code: "no_credits", status: 402 };
}

export async function createBooking(opts: {
  serviceId: string; startTime: number; trainerEmail?: string | null; occKey?: string | null;
  client: Who; source: Booking["source"]; skipPayment?: boolean; skipRules?: boolean; note?: string;
}): Promise<BookResult> {
  const cfg = await getConfig();
  const service = serviceById(cfg, opts.serviceId);
  if (!service) return { ok: false, error: "That service isn't available.", status: 400 };
  if (!cfg.booking.selfBookingEnabled && opts.source === "client") return { ok: false, error: "Online booking is turned off. Please contact us.", status: 403 };
  const now = Date.now();
  if (!opts.skipRules && opts.startTime < now + cfg.booking.minNoticeMinutes * 60000) return { ok: false, error: `Bookings need at least ${cfg.booking.minNoticeMinutes} minutes' notice.`, status: 400 };

  // Re-derive the slot server-side: never trust the browser's idea of what's open.
  const tz = cfg.business.timezone;
  const day = ymdIn(opts.startTime, tz);
  const { slots } = await listSlots({ serviceId: service.id, fromYmd: day, days: 1, trainerEmail: opts.trainerEmail || undefined });
  let slot = slots.find((s) => s.startTime === opts.startTime && (service.kind === "pt" ? s.trainerEmail === opts.trainerEmail : s.occKey === opts.occKey));
  if (!slot && opts.skipRules) {
    // Staff overrides may book outside published availability.
    if (service.kind === "pt" && opts.trainerEmail) slot = { kind: "pt", serviceId: service.id, trainerEmail: opts.trainerEmail, trainerName: null, offeringId: null, occKey: null, startTime: opts.startTime, endTime: opts.startTime + service.durationMin * 60000, capacity: 1, taken: 0, spotsLeft: 1 };
  }
  if (!slot) return { ok: false, error: "That time is no longer available.", code: "slot_taken", status: 409 };
  if (slot.spotsLeft <= 0) return { ok: false, error: "This class is full.", code: "full", status: 409 };

  const clientKey = opts.client.email.toLowerCase();
  const clientRec: any = (await tstore("clients").get(clientKey, { type: "json" })) || { email: clientKey, name: opts.client.name };
  const existing = (await allBookings()).find((b) => ACTIVE.includes(b.status) && b.clientEmail === clientKey && b.startTime < slot!.endTime && b.endTime > slot!.startTime);
  if (existing) return { ok: false, error: "You already have something booked at that time.", code: "double_booked", status: 409 };

  const id = bookingId();
  let creditsUsed = 0, paidCents = 0, paymentIntentId: string | null = null, creditOwner: string | null = null;
  if (!opts.skipPayment) {
    const pay = await payForBooking(cfg, { ...clientRec, email: clientKey }, service, id);
    if (!pay.ok) return pay;
    creditsUsed = pay.creditsUsed; paidCents = pay.paidCents; paymentIntentId = pay.paymentIntentId; creditOwner = (pay as any).creditOwner || null;
  }

  let sessionId: string | null = null;
  if (service.kind === "pt" && slot.trainerEmail) {
    // Real session record: shows on the trainer's calendar and bills through the existing rules.
    sessionId = "sess_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
    const rec: SessionRecord = {
      id: sessionId, trainerEmail: slot.trainerEmail, clientEmail: clientKey, clientName: opts.client.name,
      startTime: slot.startTime, endTime: slot.endTime, status: "scheduled", billingType: null, billedAmountCents: null,
      billingError: null, seriesId: null, createdAt: now,
    };
    await tstore(SESSIONS_STORE).setJSON(sessionId, rec);
  }

  const booking: Booking = {
    id, serviceId: service.id, serviceName: service.name, kind: service.kind, trainerEmail: slot.trainerEmail, trainerName: slot.trainerName,
    offeringId: slot.offeringId, occKey: slot.occKey, sessionId, clientEmail: clientKey, clientName: opts.client.name,
    startTime: slot.startTime, endTime: slot.endTime, status: "booked", creditsUsed, paidCents, paymentIntentId,
    source: opts.source, createdAt: now, note: opts.note, ...(creditOwner ? { creditOwner } : {}),
  } as Booking;
  await tstore("bookings").setJSON(id, booking);

  // Capacity race guard: if two people grabbed the last spot at once, the later one backs out.
  if (slot.occKey) {
    const over = (await allBookings()).filter((b) => b.occKey === slot!.occKey && ACTIVE.includes(b.status)).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    if (over.length > slot.capacity && over.slice(slot.capacity).some((b) => b.id === id)) {
      await cancelBooking(booking, "system", { force: "refund" });
      return { ok: false, error: "Someone just took the last spot.", code: "full", status: 409 };
    }
  }

  sendEmail({
    to: clientKey, transactional: true, kind: "booking_confirmation", subject: `Booked: ${service.name} — ${friendly(slot.startTime, tz)}`,
    text: `Hi ${opts.client.name.split(" ")[0] || "there"},\n\nYou're booked for ${service.name} on ${friendly(slot.startTime, tz)}${slot.trainerName ? " with " + slot.trainerName : ""}.\n\nNeed to cancel? Do it at least ${cfg.cancellation.lateCancelWindowMinutes} minutes before so it doesn't count as a used session: ${cfg.business.websiteUrl}/schedule.html\n\n${cfg.business.name}`,
  }).catch(() => {});
  return { ok: true, booking };
}

// ---------- cancel / no-show ----------

export type CancelOutcome = { booking: Booking; late: boolean; refunded: "credit" | "card" | null; forfeited: boolean; promoted?: boolean };

// kind: "cancel" = client or staff cancels; "no_show" = missed. A cancel inside the
// late window (or a no-show) is forfeited: it uses up the client's credit / payment
// instead of charging anything extra. `force: "refund"` skips the policy (system/staff override).
export async function cancelBooking(
  b: Booking, by: string, opts: { kind?: "cancel" | "no_show"; force?: "refund" | "forfeit" } = {}
): Promise<CancelOutcome> {
  const cfg = await getConfig();
  const store = tstore("bookings");
  const now = Date.now();
  const inWindow = b.startTime - now < cfg.cancellation.lateCancelWindowMinutes * 60000;
  const isNoShow = opts.kind === "no_show";
  const policyOn = isNoShow ? cfg.cancellation.noShowUsesCredit : cfg.cancellation.lateCancelUsesCredit;
  let forfeit = (inWindow || isNoShow) && policyOn;
  if (opts.force === "refund") forfeit = false;
  if (opts.force === "forfeit") forfeit = true;

  let refunded: CancelOutcome["refunded"] = null;
  if (!forfeit) {
    if (b.creditsUsed > 0) { await adjustCredits((b as any).creditOwner || b.clientEmail, b.creditsUsed, "Refund: booking canceled", b.id, by); refunded = "credit"; }
    else if (b.paymentIntentId) {
      try { await (getStripe() as any).refunds.create({ payment_intent: b.paymentIntentId }); refunded = "card"; } catch (e) { console.error("refund failed", e); }
    }
  } else if (b.creditsUsed === 0 && b.paidCents === 0 && cfg.booking.clientPays !== "none") {
    // Staff-added / comped booking that was never paid for: use one of the client's credits now if they have one.
    if ((await getCredits(b.clientEmail)) > 0) await adjustCredits(b.clientEmail, -1, isNoShow ? "No-show" : "Late cancel", b.id, by);
  }

  const updated: Booking = { ...b, status: isNoShow ? "no_show" : forfeit ? "late_canceled" : "canceled", canceledAt: now, forfeited: forfeit };
  await store.setJSON(b.id, updated);

  // One-on-one: keep the trainer's session record in step. Existing rules decide how the
  // TRAINER is billed (late cancel uses a trainer voucher first).
  if (b.sessionId) {
    const sStore = tstore(SESSIONS_STORE);
    const sess: any = await sStore.get(b.sessionId, { type: "json" });
    if (sess && sess.status === "scheduled") {
      if (isNoShow) await sStore.setJSON(sess.id, { ...sess, status: "no_show", billingError: null });
      else await sStore.setJSON(sess.id, await cancelSessionAndBill(sess));
    }
  }

  let promoted = false;
  if (updated.occKey && !isNoShow) {
    const { promoteWaitlist } = await import("./waitlist.mts");
    promoted = await promoteWaitlist(updated.occKey);
  }
  return { booking: updated, late: inWindow, refunded, forfeited: forfeit, promoted };
}
