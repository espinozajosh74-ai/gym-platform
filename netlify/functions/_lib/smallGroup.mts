import { getStore } from "@netlify/blobs";
import { todayInApolloTimeZone } from "./coldPlunge.mts";

// Longevity Lab (Small Group Training) bookable calendar.
//
// Weekly schedule (Pacific time), capped at 5 people per class:
// Mon - Thu 7:00 AM, 12:00 PM and 6:00 PM
// Fri 7:00 AM
// Sat 8:00 AM and 9:00 AM
// = 15 classes / 75 spots per week. Edit WEEKLY_SCHEDULE to add or remove
// slots; everything else (availability, booking, checkout pages) reads it.
//
// Bookings are stored per class slot under the key "YYYY-MM-DD_HH:MM".
// Legacy bookings from the old Wed/Fri 8:00 AM-only schedule were stored
// under the bare date key; getAvailabilityForSlot still reads those for the
// 08:00 slot so nothing booked before the switch is lost.
export const SMALL_GROUP_BOOKINGS_STORE = "small-group-bookings";
export const SMALL_GROUP_CAPACITY = 5;
export const PROGRAM_NAME = "Longevity Lab";

// 6-Week Longevity Reset cohort window (reset.mts reads these too).
// During the cohort, HELD spots in every class are kept for Reset clients;
// any held spot still empty opens to everyone at 8:00 AM PT on the Monday of
// that class's week. Admin changes the held number (0-5) without a deploy.
export const RESET_COHORT_START = "2027-01-04";
export const RESET_COHORT_WEEKS = 6;
export const SMALL_GROUP_SETTINGS_STORE = "small-group-settings";
export const DEFAULT_RESET_HOLD = 2;

// getUTCDay(): Sun=0 .. Sat=6
export const WEEKLY_SCHEDULE: Record<number, string[]> = {
  1: ["07:00", "12:00", "18:00"],
  2: ["07:00", "12:00", "18:00"],
  3: ["07:00", "12:00", "18:00"],
  4: ["07:00", "12:00", "18:00"],
  5: ["07:00"],
  6: ["08:00", "09:00"],
};

// Weekly booking caps by membership tier. Legacy tiers ("8"/"12") map to
// 2x/3x. A custom-priced member (smallGroupCustomAmountCents) with no
// recognised tier has no cap.
export const WEEKLY_CAP_BY_TIER: Record<string, number> = {
  "2x": 2, "3x": 3, unlimited: 6, "8": 2, "12": 3,
};

// Kept for older callers that imported the single fixed time.
export const SMALL_GROUP_TIME = "08:00";

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const ms = Date.UTC(year, month - 1, day) + days * 24 * 60 * 60 * 1000;
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function dateStrDayOfWeek(dateStr: string): number {
  const [year, month, day] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function slotsForDate(dateStr: string): string[] {
  return WEEKLY_SCHEDULE[dateStrDayOfWeek(dateStr)] || [];
}

export function isValidClass(dateStr: string, time: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && slotsForDate(dateStr).includes(time);
}

// Back-compat: a date is "eligible" if it has at least one class.
export function isEligibleClassDate(dateStr: string): boolean {
  return slotsForDate(dateStr).length > 0;
}

export function slotKey(date: string, time: string) {
  return `${date}_${time}`;
}

export function formatTime(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

// Current wall-clock time in Pacific as "HH:MM".
export function nowTimeInApolloTimeZone(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const h = parts.find((p) => p.type === "hour")?.value || "00";
  const m = parts.find((p) => p.type === "minute")?.value || "00";
  return `${h === "24" ? "00" : h}:${m}`;
}

// Members can book any class that hasn't started yet (same-day allowed).
// Guests booking a free Longevity Assessment must book at least a day ahead.
export function minBookableDate(isMember: boolean): string {
  const today = todayInApolloTimeZone();
  return isMember ? today : addDaysToDateStr(today, 1);
}

export function isBookableNow(date: string, time: string, isMember: boolean): boolean {
  if (!isValidClass(date, time)) return false;
  const min = minBookableDate(isMember);
  if (date < min) return false;
  if (date === todayInApolloTimeZone() && time <= nowTimeInApolloTimeZone()) return false;
  return true;
}

export interface SmallGroupBooking {
  date: string; // "YYYY-MM-DD"
  time: string; // "HH:MM"
  name: string;
  email: string;
  kind: "member" | "onetime" | "assessment" | "reset"; // assessment = free Longevity Assessment; reset = 6-Week Reset client
  paymentIntentId: string | null;
  bookedAt: number;
  recurring?: boolean; // booked from the Reset client's weekly times (rebooked if they change times)
}

// ---- Reset held spots ----
export function resetCohortEnd(): string {
  return addDaysToDateStr(RESET_COHORT_START, RESET_COHORT_WEEKS * 7 - 1);
}
export function inResetCohort(date: string): boolean {
  return date >= RESET_COHORT_START && date <= resetCohortEnd();
}
const settingsStore = () => getStore({ name: SMALL_GROUP_SETTINGS_STORE, consistency: "strong" });
export async function getResetHoldCount(): Promise<number> {
  const v: any = await settingsStore().get("reset-hold", { type: "json" });
  const n = typeof v?.count === "number" ? v.count : DEFAULT_RESET_HOLD;
  return Math.max(0, Math.min(SMALL_GROUP_CAPACITY, Math.round(n)));
}
export async function setResetHoldCount(n: number): Promise<number> {
  const count = Math.max(0, Math.min(SMALL_GROUP_CAPACITY, Math.round(Number(n) || 0)));
  await settingsStore().setJSON("reset-hold", { count, updatedAt: Date.now() });
  return count;
}
// Epoch ms for a Pacific wall-clock time (handles PST/PDT).
export function pacificEpoch(dateStr: string, hhmm: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  for (const off of [8, 7]) {
    const t = Date.UTC(y, m - 1, d, h + off, mi);
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t));
    if (parts.startsWith(dateStr) && parts.includes(`${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`)) return t;
  }
  return Date.UTC(y, m - 1, d, h + 8, mi);
}
// Held spots open to everyone at 8:00 AM PT on the Monday of the class's week.
export function holdReleaseAt(date: string): number {
  return pacificEpoch(weekStart(date), "08:00");
}
// Held spots in this class still waiting for a Reset client (0 outside the cohort or after release).
export async function heldOpenSpots(date: string, time: string, bookings?: SmallGroupBooking[]): Promise<number> {
  if (!inResetCohort(date) || Date.now() >= holdReleaseAt(date)) return 0;
  const hold = await getResetHoldCount();
  if (!hold) return 0;
  const list = bookings || (await readSlot(date, time));
  const resetBooked = list.filter((b) => b.kind === "reset").length;
  return Math.max(0, hold - resetBooked);
}

export function getSmallGroupBookingsStore() {
  // Strong consistency so capacity is never oversold.
  return getStore({ name: SMALL_GROUP_BOOKINGS_STORE, consistency: "strong" });
}

async function readSlot(date: string, time: string): Promise<SmallGroupBooking[]> {
  const store = getSmallGroupBookingsStore();
  const current = ((await store.get(slotKey(date, time), { type: "json" })) as SmallGroupBooking[] | null) || [];
  if (time === "08:00") {
    const legacy = ((await store.get(date, { type: "json" })) as SmallGroupBooking[] | null) || [];
    return [...legacy.map((b) => ({ ...b, time: b.time || "08:00" })), ...current];
  }
  return current;
}

export interface SmallGroupAvailability {
  date: string;
  time: string;
  label: string;
  capacity: number;
  spotsBooked: number;
  spotsAvailable: number;
  full: boolean;
  heldForReset?: number; // held spots not shown to this caller (Reset cohort)
}

// asReset: the caller is a Reset client, who can use held spots too.
export async function getAvailabilityForSlot(date: string, time: string, asReset = false): Promise<SmallGroupAvailability> {
  const bookings = await readSlot(date, time);
  const spotsBooked = bookings.length;
  const held = asReset ? 0 : await heldOpenSpots(date, time, bookings);
  const spotsAvailable = Math.max(0, SMALL_GROUP_CAPACITY - spotsBooked - held);
  return {
    date, time, label: formatTime(time),
    capacity: SMALL_GROUP_CAPACITY, spotsBooked, spotsAvailable, full: spotsAvailable <= 0, heldForReset: held,
  };
}

// Back-compat wrapper (first slot of the day).
export async function getAvailabilityForDate(date: string): Promise<SmallGroupAvailability> {
  const time = slotsForDate(date)[0] || SMALL_GROUP_TIME;
  return getAvailabilityForSlot(date, time);
}

// Every bookable class in the next `days` days for this caller type.
export async function listUpcomingClasses(isMember: boolean, days = 14, asReset = false): Promise<SmallGroupAvailability[]> {
  const out: SmallGroupAvailability[] = [];
  const start = minBookableDate(isMember);
  for (let i = 0; i < days; i++) {
    const date = addDaysToDateStr(start, i);
    for (const time of slotsForDate(date)) {
      if (!isBookableNow(date, time, isMember)) continue;
      out.push(await getAvailabilityForSlot(date, time, asReset));
    }
  }
  return out;
}

// Monday (YYYY-MM-DD) of the week containing dateStr.
export function weekStart(dateStr: string): string {
  const dow = dateStrDayOfWeek(dateStr);
  return addDaysToDateStr(dateStr, dow === 0 ? -6 : 1 - dow);
}

export async function countMemberBookingsInWeek(email: string, dateStr: string): Promise<number> {
  const monday = weekStart(dateStr);
  let count = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDaysToDateStr(monday, i);
    for (const t of slotsForDate(d)) {
      const bookings = await readSlot(d, t);
      count += bookings.filter((b) => b.email.toLowerCase() === email.toLowerCase()).length;
    }
  }
  return count;
}

// Books a spot if the slot is valid and not full. Returns false if full or
// already booked by this email (caller treats as 409).
export async function tryBookSlot(booking: SmallGroupBooking): Promise<boolean> {
  if (!isValidClass(booking.date, booking.time)) return false;
  const store = getSmallGroupBookingsStore();
  const all = await readSlot(booking.date, booking.time);
  // Everyone except Reset clients has to leave the held Reset spots open.
  const held = booking.kind === "reset" ? 0 : await heldOpenSpots(booking.date, booking.time, all);
  if (all.length + held >= SMALL_GROUP_CAPACITY) return false;
  if (all.some((b) => b.email.toLowerCase() === booking.email.toLowerCase())) return false;
  const key = slotKey(booking.date, booking.time);
  const current = ((await store.get(key, { type: "json" })) as SmallGroupBooking[] | null) || [];
  current.push(booking);
  await store.setJSON(key, current);
  return true;
}

// Removes this email's booking from a class. Returns the removed booking or null.
export async function removeBooking(date: string, time: string, email: string): Promise<SmallGroupBooking | null> {
  const store = getSmallGroupBookingsStore();
  const e = email.toLowerCase();
  for (const key of time === "08:00" ? [slotKey(date, time), date] : [slotKey(date, time)]) {
    const list = ((await store.get(key, { type: "json" })) as SmallGroupBooking[] | null) || [];
    const i = list.findIndex((b) => b.email.toLowerCase() === e);
    if (i >= 0) {
      const [removed] = list.splice(i, 1);
      await store.setJSON(key, list);
      return { ...removed, time: removed.time || time };
    }
  }
  return null;
}

// This email's bookings between two dates (inclusive), in date/time order.
export async function bookingsForEmail(email: string, fromDate: string, toDate: string): Promise<SmallGroupBooking[]> {
  const e = email.toLowerCase();
  const out: SmallGroupBooking[] = [];
  for (let d = fromDate; d <= toDate; d = addDaysToDateStr(d, 1)) {
    for (const t of slotsForDate(d)) {
      for (const b of await readSlot(d, t)) if (b.email.toLowerCase() === e) out.push({ ...b, date: d, time: t });
    }
  }
  return out;
}

export function scheduleSummary(): string {
  return "Mon–Thu 7:00 AM, 12:00 PM & 6:00 PM · Fri 7:00 AM · Sat 8:00 & 9:00 AM";
}
