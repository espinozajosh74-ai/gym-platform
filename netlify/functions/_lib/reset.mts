declare const Netlify: any;

import { RESET_COHORT_START, WEEKLY_SCHEDULE } from "./smallGroup.mts";
import { env } from "./secrets.mts";

// 6-Week Longevity Reset settings shared by the checkout, the 2nd-payment cron
// and the public config endpoint. Change the cohort or class times here.
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function label(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
// e.g. ["Mon 7:00 AM", "Mon 12:00 PM", "Mon 6:00 PM", ...] in weekday order (Mon first).
export function classTimeLabels(): string[] {
  const out: string[] = [];
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    for (const t of [...(WEEKLY_SCHEDULE[d] || [])].sort()) out.push(`${DAY[d]} ${label(t)}`);
  }
  return out;
}

export const RESET = {
  priceCents: 49700,
  splitDays: 14,
  cohortName: "New Year Longevity Reset",
  startDate: RESET_COHORT_START, // set in _lib/smallGroup.mts (also drives the held class spots)
  startLabel: "Monday, January 4, 2027",
  // Pulled from the Longevity Lab schedule (_lib/smallGroup.mts WEEKLY_SCHEDULE),
  // so adding a class there adds it to the Reset checkout automatically.
  classTimes: classTimeLabels(),
};

export const RESET_STORE = "reset-purchases";

// Class booking for Reset buyers. A paid Reset unlocks Longevity Lab booking from
// the day they pay through the end of week 6 (no Longevity Lab membership needed),
// capped at 3 classes a week (18 sessions over 6 weeks).
export const RESET_WEEKS = 6;
export const RESET_WEEKLY_CAP = 3;
export function resetAccessEndsAt(): number {
  // Midnight Pacific after the last day of week 6 (start + 42 days).
  return Date.parse(`${RESET.startDate}T00:00:00-08:00`) + RESET_WEEKS * 7 * 24 * 60 * 60 * 1000;
}
export function hasResetAccess(record: any): boolean {
  return typeof record?.resetAccessUntil === "number" && Date.now() < record.resetAccessUntil;
}

export const money = (cents: any) => `$${(Number(cents || 0) / 100).toFixed(2)}`;

export function fmtDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", year: "numeric" });
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

// Client-facing email (receipts/welcome). Never throws.
export async function sendEmail(opts: { to: string[]; subject: string; text: string; replyTo?: string }): Promise<boolean> {
  const apiKey = env("RESEND_API_KEY");
  if (!apiKey || !opts.to.length) return false;
  const from = env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " <onboarding@resend.dev>";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: opts.to, subject: opts.subject, text: opts.text, ...(opts.replyTo ? { reply_to: opts.replyTo } : {}) }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
