declare const Netlify: any;
import crypto from "node:crypto";
import { tstore, getConfig } from "./tenant.mts";
import { SESSIONS_STORE } from "./sessions.mts";
import { allBookings } from "./booking.mts";
import { env } from "./secrets.mts";

function secret(): string { return env("SESSION_SECRET") || "dev-secret"; }

// Short check-in code a client can read out / type at the front desk (no QR library needed).
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function clientCode(email: string): string {
  const h = crypto.createHmac("sha256", secret()).update("code:" + email.toLowerCase()).digest();
  let out = ""; for (let i = 0; i < 6; i++) out += ALPHABET[h[i] % ALPHABET.length];
  return out;
}

// Personal referral code: first name + 4 chars of an HMAC, e.g. "CODY-7KQ2".
export function referralCodeFor(name: string, email: string): string {
  const h = crypto.createHmac("sha256", secret()).update("ref:" + email.toLowerCase()).digest();
  let tail = ""; for (let i = 0; i < 4; i++) tail += ALPHABET[h[i] % ALPHABET.length];
  const first = String(name || "FRIEND").split(" ")[0].toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8) || "FRIEND";
  return `${first}-${tail}`;
}
export async function resolveReferralCode(code: string): Promise<any | null> {
  const want = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{1,8}-[A-Z2-9]{4}$/.test(want)) return null;
  const store = tstore("clients");
  const { blobs } = await store.list();
  for (const b of blobs) { const c: any = await store.get(b.key, { type: "json" }); if (c && c.status === "active" && referralCodeFor(c.name, c.email) === want) return c; }
  return null;
}

// Calendar subscription token for a client (works in Google / Apple / Outlook).
export async function clientCalendarToken(email: string, regenerate = false): Promise<string> {
  const store = tstore("client-calendar-tokens");
  const key = email.toLowerCase();
  const existing: any = await store.get("by:" + key, { type: "json" });
  if (existing?.token && !regenerate) return existing.token;
  if (existing?.token) await store.delete("tok:" + existing.token);
  const token = crypto.randomBytes(20).toString("base64url");
  await store.setJSON("by:" + key, { token });
  await store.setJSON("tok:" + token, { email: key });
  return token;
}
export async function emailFromCalendarToken(token: string): Promise<string | null> {
  const r: any = await tstore("client-calendar-tokens").get("tok:" + token, { type: "json" });
  return r?.email || null;
}

const esc = (t: string) => String(t || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
const fold = (l: string) => { if (l.length <= 75) return l; let o = "", r = l; while (r.length > 75) { o += r.slice(0, 75) + "\r\n "; r = r.slice(75); } return o + r; };
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

export async function buildClientIcs(email: string): Promise<string> {
  const cfg = await getConfig();
  const key = email.toLowerCase();
  const events: { uid: string; start: number; end: number; title: string; desc: string; cancelled: boolean }[] = [];
  const bookedSessionIds = new Set<string>();
  for (const b of await allBookings()) {
    if (b.clientEmail !== key) continue;
    if (b.sessionId) bookedSessionIds.add(b.sessionId);
    events.push({ uid: b.id, start: b.startTime, end: b.endTime, title: `${b.serviceName}${b.trainerName ? " with " + b.trainerName : ""}`, desc: `Booked at ${cfg.business.name}`, cancelled: !["booked", "checked_in", "completed"].includes(b.status) });
  }
  const sStore = tstore(SESSIONS_STORE);
  const { blobs } = await sStore.list();
  for (const bl of blobs) {
    const s: any = await sStore.get(bl.key, { type: "json" });
    if (!s || s.clientEmail !== key || bookedSessionIds.has(s.id)) continue;
    events.push({ uid: s.id, start: s.startTime, end: s.endTime, title: `Training session — ${cfg.business.shortName}`, desc: "", cancelled: s.status === "canceled" || s.status === "no_show" });
  }
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//${cfg.business.name}//Client Calendar//EN`, "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${esc(cfg.business.name)} sessions`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  for (const e of events) lines.push("BEGIN:VEVENT", `UID:${e.uid}@${cfg.business.shortName.toLowerCase().replace(/\W/g, "")}`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(e.start)}`, `DTEND:${stamp(e.end)}`, fold(`SUMMARY:${esc(e.title)}`), ...(e.desc ? [fold(`DESCRIPTION:${esc(e.desc)}`)] : []), `STATUS:${e.cancelled ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT");
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
