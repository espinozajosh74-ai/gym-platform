import { getStore } from "@netlify/blobs";

// Cold Plunge drop-in scheduling. Open 7:00-10:30 AM Pacific, 30-minute
// slots, one spot (tub) per slot. Active Cold Plunge Members can book any
// available slot starting today; the one-time $25 guest pass requires
// booking at least a day ahead (see stripe-cold-plunge-onetime.mts) so
// same-day drop-in access stays a membership perk.
export const COLD_PLUNGE_BOOKINGS_STORE = "cold-plunge-bookings";

export const COLD_PLUNGE_OPEN_HOUR = 7; // 7:00 AM
export const COLD_PLUNGE_CLOSE_HOUR = 11; // last bookable slot starts 10:30 AM
export const COLD_PLUNGE_SLOT_MINUTES = 30;

// our gym operates exclusively in California -- see the matching comment
// in sessions-create.mts for why this "double conversion" trick is needed
// instead of a plain `new Date(...)` (which would silently use the Netlify
// Function's own UTC runtime clock instead of Pacific time).
export const APOLLO_TIME_ZONE = "America/Los_Angeles";

export function zonedTimeToUtcMs(dateStr: string, timeStr: string, timeZone: string = APOLLO_TIME_ZONE): number {
  const [year, month, day] = dateStr.split("-").map(Number);
  const [hour, minute] = timeStr.split(":").map(Number);

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);

  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(utcGuess))) parts[p.type] = p.value;

  const zonedGuess = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) === 24 ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );

  return utcGuess + (utcGuess - zonedGuess);
}

// Today's date as "YYYY-MM-DD" in Pacific time, regardless of the server's
// own UTC clock.
export function todayInApolloTimeZone(): string {
  const dtf = new Intl.DateTimeFormat("en-CA", { timeZone: APOLLO_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
  return dtf.format(new Date());
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const ms = Date.UTC(year, month - 1, day) + days * 24 * 60 * 60 * 1000;
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

// The earliest bookable date for the given caller type. Active Cold Plunge
// Members can book today (same-day/drop-in); everyone else (the $25
// one-time guest pass) must book at least one day ahead.
export function minBookableDate(isMember: boolean): string {
  const today = todayInApolloTimeZone();
  return isMember ? today : addDaysToDateStr(today, 1);
}

// All slot start times for a single day, "HH:MM" 24h, e.g.
// ["07:00","07:30",...,"10:30"].
export function allSlotTimes(): string[] {
  const times: string[] = [];
  const totalMinutes = (COLD_PLUNGE_CLOSE_HOUR - COLD_PLUNGE_OPEN_HOUR) * 60;
  for (let m = 0; m < totalMinutes; m += COLD_PLUNGE_SLOT_MINUTES) {
    const hour = COLD_PLUNGE_OPEN_HOUR + Math.floor(m / 60);
    const minute = m % 60;
    times.push(`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
  }
  return times;
}

export function isValidSlotTime(timeStr: string): boolean {
  return allSlotTimes().includes(timeStr);
}

export interface ColdPlungeBooking {
  date: string; // "YYYY-MM-DD"
  time: string; // "HH:MM"
  name: string;
  email: string;
  kind: "member" | "onetime";
  paymentIntentId: string | null;
  bookedAt: number;
  // One-time passes only: true from checkout start until Stripe confirms payment.
  pendingPayment?: boolean;
  paidAt?: number;
}

// A one-time pass holds its slot while the buyer pays. If payment never
// completes (card declined, tab closed), the slot opens again after this long.
// Bookings made before this rule existed have no pendingPayment flag and stay booked.
export const UNPAID_HOLD_MS = 30 * 60 * 1000;

export function holdsSlot(b: ColdPlungeBooking | null | undefined, now: number = Date.now()): boolean {
  if (!b) return false;
  if (b.kind === "onetime" && b.pendingPayment === true && now - (b.bookedAt || 0) > UNPAID_HOLD_MS) return false;
  return true;
}

function slotKey(date: string, time: string): string {
  return `${date}_${time}`;
}

export function getColdPlungeBookingsStore() {
  // Strong consistency: a booking just made by one person must immediately
  // be visible to the next person checking availability for the same slot,
  // or two people could both be shown the slot as open.
  return getStore({ name: COLD_PLUNGE_BOOKINGS_STORE, consistency: "strong" });
}

export async function getAvailabilityForDate(date: string): Promise<{ time: string; available: boolean }[]> {
  const store = getColdPlungeBookingsStore();
  const times = allSlotTimes();
  const results = await Promise.all(
    times.map(async (time) => {
      const existing = (await store.get(slotKey(date, time), { type: "json" })) as ColdPlungeBooking | null;
      return { time, available: !holdsSlot(existing) };
    })
  );
  return results;
}

// Books a slot if it's still open. Returns true if booked, false if the
// slot was already taken (caller should treat this as a 409).
export async function tryBookSlot(booking: ColdPlungeBooking): Promise<boolean> {
  const store = getColdPlungeBookingsStore();
  const key = slotKey(booking.date, booking.time);
  const existing = (await store.get(key, { type: "json" })) as ColdPlungeBooking | null;
  if (holdsSlot(existing)) return false;
  const record: ColdPlungeBooking = booking.kind === "onetime" && booking.paymentIntentId
    ? { ...booking, pendingPayment: true }
    : booking;
  await store.setJSON(key, record);
  return true;
}

// Called from the Stripe webhook when a one-time pass payment succeeds.
// "paid"     -> the slot is now confirmed for this buyer
// "conflict" -> the unpaid hold expired and someone else booked the slot first (staff must rebook or refund)
// "missing"  -> no booking found for this payment
export async function markOneTimePassPaid(
  date: string, time: string, paymentIntentId: string, info: { name?: string; email?: string } = {},
): Promise<"paid" | "conflict" | "missing"> {
  if (!date || !time || !paymentIntentId) return "missing";
  const store = getColdPlungeBookingsStore();
  const key = slotKey(date, time);
  const existing = (await store.get(key, { type: "json" })) as ColdPlungeBooking | null;
  if (existing && existing.paymentIntentId === paymentIntentId) {
    if (existing.pendingPayment || !existing.paidAt) await store.setJSON(key, { ...existing, pendingPayment: false, paidAt: Date.now() });
    return "paid";
  }
  if (!holdsSlot(existing)) {
    // Hold expired but nobody took the slot: give it back to the buyer who paid.
    await store.setJSON(key, {
      date, time, name: info.name || "", email: info.email || "", kind: "onetime",
      paymentIntentId, bookedAt: Date.now(), pendingPayment: false, paidAt: Date.now(),
    });
    return "paid";
  }
  return "conflict";
}
