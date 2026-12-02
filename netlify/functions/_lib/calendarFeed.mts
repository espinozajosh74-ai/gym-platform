import { env as env } from "./secrets.mts";
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";
import type { SessionRecord } from "./sessions.mts";

// One-way calendar sync: our gym's schedule -> the trainer's own Google
// Calendar / Apple Calendar / Outlook, via a standard iCal (.ics)
// subscription feed. This is deliberately NOT a two-way Google Calendar API
// integration — that would need Google OAuth (a reviewed consent screen for
// production use), push-notification webhooks, token refresh, and conflict
// resolution for edits made on either side. A subscribe-by-URL .ics feed
// needs none of that: every calendar app (Google, Apple, Outlook) supports
// "subscribe to calendar by URL" natively, it auto-refreshes on its own
// schedule (typically every few hours — that refresh interval is controlled
// by the subscribing calendar app, not by us), and it can't be used to make
// changes back into our gym, so vouchers can still only ever be pulled by
// creating/completing a session inside the Trainer Portal itself.

const CALENDAR_TOKENS_STORE = "trainer-calendar-tokens"; // token -> trainerEmail
const TRAINERS_STORE = "trainers";

export function generateCalendarToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

// Returns the trainer's existing calendar token, or null if they've never
// generated one.
export async function getCalendarToken(trainerEmail: string): Promise<string | null> {
  const store = getStore({ name: TRAINERS_STORE, consistency: "strong" });
  const trainer = await store.get(trainerEmail, { type: "json" });
  return trainer?.calendarToken || null;
}

// Creates a new token (or replaces the old one — old links stop working,
// which is the point of a "regenerate" action if a link ever leaks).
export async function regenerateCalendarToken(trainerEmail: string): Promise<string> {
  const trainerStore = getStore({ name: TRAINERS_STORE, consistency: "strong" });
  const tokenStore = getStore({ name: CALENDAR_TOKENS_STORE, consistency: "strong" });

  const trainer = await trainerStore.get(trainerEmail, { type: "json" });
  if (!trainer) throw new Error("Trainer account not found.");

  // Clean up the old token's reverse-lookup entry so a leaked/rotated link
  // can never be used again, even if someone still has it saved.
  if (trainer.calendarToken) {
    await tokenStore.delete(trainer.calendarToken);
  }

  const token = generateCalendarToken();
  trainer.calendarToken = token;
  await trainerStore.setJSON(trainerEmail, trainer);
  await tokenStore.setJSON(token, { trainerEmail });

  return token;
}

export async function resolveTrainerEmailFromToken(token: string): Promise<string | null> {
  if (!token) return null;
  const tokenStore = getStore({ name: CALENDAR_TOKENS_STORE, consistency: "strong" });
  const record = await tokenStore.get(token, { type: "json" });
  return record?.trainerEmail || null;
}

// --- ICS generation (RFC 5545) ---

function icsEscape(text: string): string {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

// RFC 5545 requires folding lines longer than 75 octets by inserting
// CRLF + a leading space before the continuation. Most calendar apps
// tolerate long lines fine, but folding keeps this spec-compliant for the
// stricter ones (Outlook in particular).
function foldLine(line: string): string {
  if (line.length <= 75) return line;
  let result = "";
  let rest = line;
  while (rest.length > 75) {
    result += rest.slice(0, 75) + "\r\n ";
    rest = rest.slice(75);
  }
  return result + rest;
}

function toIcsDateUtc(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function statusSummary(s: SessionRecord): string {
  const label = { scheduled: "Session", completed: "Session (completed)", canceled: "Session (canceled)", no_show: "Session (no-show)", payment_failed: "Session (payment failed)" }[s.status] || "Session";
  return `${label} — ${s.clientName}`;
}

function icsStatus(s: SessionRecord): string {
  if (s.status === "canceled" || s.status === "no_show") return "CANCELLED";
  if (s.status === "scheduled") return "CONFIRMED";
  return "CONFIRMED";
}

export function buildIcsFeed(trainerEmail: string, sessions: SessionRecord[]): string {
  const now = toIcsDateUtc(Date.now());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//" + (env("BUSINESS_NAME") || "our gym") + "//Trainer Schedule//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape("" + (env("BUSINESS_NAME") || "our gym") + " Sessions")}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];

  for (const s of sessions) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${s.id}@gym-platform`,
      `DTSTAMP:${now}`,
      `DTSTART:${toIcsDateUtc(s.startTime)}`,
      `DTEND:${toIcsDateUtc(s.endTime)}`,
      `SUMMARY:${icsEscape(statusSummary(s))}`,
      `DESCRIPTION:${icsEscape(
        [
          s.clientEmail ? `Client: ${s.clientName} (${s.clientEmail})` : `Client: ${s.clientName}`,
          s.billingType ? `Billing: ${s.billingType}` : null,
          s.billingError ? `Billing issue: ${s.billingError}` : null,
        ]
          .filter(Boolean)
          .join("\\n")
      )}`,
      `STATUS:${icsStatus(s)}`,
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join("\r\n") + "\r\n";
}
