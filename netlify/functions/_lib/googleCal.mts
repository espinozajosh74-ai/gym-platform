declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { SESSIONS_STORE } from "./sessions.mts";
import { env as secretEnv } from "./secrets.mts";

// Two-way Google Calendar sync for trainers.
//  - our gym -> Google: each upcoming our gym session is written to the trainer's
//    primary Google Calendar as an event (idempotent: the event id is derived from
//    the session id, so a double sync can never create duplicates).
//  - Google -> our gym: the trainer's other (non-our gym) Google events are read and
//    shown as grey "busy" blocks on the Schedule calendar.
// our gym stays the source of truth for sessions and billing: editing an our gym
// event inside Google does not move the session.

export const GOOGLE_STORE = "trainer-google"; // email -> { refreshToken, googleEmail, ... }
export const GCAL_LINKS_STORE = "gcal-links"; // sessionId -> { start, end, name, deleted? }
export const REDIRECT_URI = "" + (env("URL") || "") + "/api/trainers/google/callback";
export const SCOPES = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/userinfo.email";

const TZ = "America/Los_Angeles";
const MAX_CALLS_PER_SYNC = 60;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const LOOKAHEAD_MS = 120 * 24 * 60 * 60 * 1000;

function env(name: string): string {
  try {
    return secretEnv(name) || "";
  } catch {
    return "";
  }
}

export function googleConfigured(): boolean {
  return !!(env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET"));
}

export function buildAuthUrl(state: string): string {
  const p = new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"),
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return "https://accounts.google.com/o/oauth2/v2/auth?" + p.toString();
}

async function tokenRequest(params: Record<string, string>): Promise<any> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), ...params }).toString(),
  });
  const data: any = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

export async function exchangeCode(code: string) {
  return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI });
}

export async function googleUserEmail(accessToken: string): Promise<string | null> {
  try {
    const r = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
    const d: any = await r.json();
    return d?.email || null;
  } catch {
    return null;
  }
}

export async function revokeToken(token: string) {
  try {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
  } catch {
    // best effort
  }
}

export const gstore = () => getStore({ name: GOOGLE_STORE, consistency: "strong" });
const lstore = () => getStore({ name: GCAL_LINKS_STORE, consistency: "strong" });

// Returns an access token for this trainer, or a reason it can't.
export async function accessTokenFor(email: string): Promise<{ token?: string; error?: string; record?: any }> {
  const store = gstore();
  const record: any = await store.get(email, { type: "json" });
  if (!record?.refreshToken) return { error: "not_connected" };
  const { ok, data } = await tokenRequest({ grant_type: "refresh_token", refresh_token: record.refreshToken });
  if (!ok || !data?.access_token) {
    if (data?.error === "invalid_grant") {
      record.needsReconnect = true;
      record.lastError = "Google access was removed or expired. Please reconnect.";
      await store.setJSON(email, record);
      return { error: "needs_reconnect", record };
    }
    return { error: "token_error", record };
  }
  return { token: data.access_token, record };
}

// Deterministic event id so repeated syncs can never duplicate an event.
// Google event ids must be lowercase base32hex (0-9, a-v), so hex-encode the session id.
export function eventIdFor(sessionId: string): string {
  return "ap" + Array.from(new TextEncoder().encode(sessionId)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function eventBody(s: any) {
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    summary: `${s.clientName} (${env("BUSINESS_NAME") || "our gym"})`,
    description: "Booked in the " + (env("BUSINESS_NAME") || "our gym") + " Trainer Portal. Move or cancel it there so billing stays correct.",
    location: "" + (env("BUSINESS_NAME") || "our gym") + ", " + (env("BUSINESS_ADDRESS") || "our studio") + "",
    start: { dateTime: iso(s.startTime), timeZone: TZ },
    end: { dateTime: iso(s.endTime), timeZone: TZ },
    extendedProperties: { private: { apolloSessionId: s.id } },
  };
}

const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

async function gcal(token: string, method: string, url: string, body?: any) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // empty body (e.g. DELETE)
  }
  return { status: res.status, ok: res.ok, data };
}

// Reconcile this trainer's our gym sessions into their Google Calendar.
export async function syncTrainer(email: string) {
  const at = await accessTokenFor(email);
  if (!at.token) return { synced: false, reason: at.error };
  const token = at.token;

  const sstore = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const links = lstore();
  const now = Date.now();
  const from = now - LOOKBACK_MS;
  const to = now + LOOKAHEAD_MS;

  const { blobs } = await sstore.list();
  const mine: any[] = [];
  for (const b of blobs) {
    const s: any = await sstore.get(b.key, { type: "json" });
    if (s && s.trainerEmail === email && s.endTime >= from && s.startTime <= to) mine.push(s);
  }

  let calls = 0;
  let created = 0, updated = 0, removed = 0, skipped = 0;
  let more = false;
  for (const s of mine) {
    if (calls >= MAX_CALLS_PER_SYNC) { more = true; break; }
    const want = s.status !== "canceled" && s.status !== "no_show";
    const link: any = await links.get(s.id, { type: "json" });
    const id = eventIdFor(s.id);

    if (want) {
      if (link?.deleted) { skipped++; continue; }
      const same = link && link.start === s.startTime && link.end === s.endTime && link.name === s.clientName;
      if (same) continue;
      calls++;
      let r;
      if (link) {
        r = await gcal(token, "PATCH", `${CAL}/${id}`, eventBody(s));
        if (r.status === 404 || r.status === 410) {
          // The trainer deleted it in Google on purpose: leave it deleted.
          await links.setJSON(s.id, { deleted: true });
          skipped++;
          continue;
        }
        if (r.ok) updated++;
      } else {
        r = await gcal(token, "POST", CAL, { id, ...eventBody(s) });
        if (r.status === 409) {
          // Already exists (a parallel sync or a previous run created it): just update it.
          r = await gcal(token, "PATCH", `${CAL}/${id}`, eventBody(s));
          if (r.ok) updated++;
        } else if (r.ok) created++;
      }
      if (r.ok) await links.setJSON(s.id, { start: s.startTime, end: s.endTime, name: s.clientName });
    } else if (link && !link.deleted) {
      calls++;
      const r = await gcal(token, "DELETE", `${CAL}/${id}`);
      if (r.ok || r.status === 404 || r.status === 410) {
        await links.delete(s.id);
        removed++;
      }
    }
  }

  const rec: any = at.record;
  rec.lastSyncAt = now;
  rec.lastError = null;
  rec.needsReconnect = false;
  await gstore().setJSON(email, rec);
  return { synced: true, created, updated, removed, skipped, more };
}

// The trainer's own (non-our gym) Google events in [from, to], as busy blocks.
export async function fetchBusy(email: string, from: number, to: number) {
  const at = await accessTokenFor(email);
  if (!at.token) return { error: at.error };
  const p = new URLSearchParams({
    timeMin: new Date(from).toISOString(),
    timeMax: new Date(to).toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: "250",
    fields: "items(id,summary,start,end,status,transparency,extendedProperties/private)",
  });
  const r = await gcal(at.token, "GET", `${CAL}?${p.toString()}`);
  if (!r.ok) return { error: "google_error" };
  const out: any[] = [];
  for (const e of r.data?.items || []) {
    if (e.status === "cancelled" || e.transparency === "transparent") continue;
    if (e.extendedProperties?.private?.apolloSessionId) continue;
    const allDay = !!e.start?.date && !e.start?.dateTime;
    const start = Date.parse(e.start?.dateTime || e.start?.date);
    const end = Date.parse(e.end?.dateTime || e.end?.date);
    if (isNaN(start) || isNaN(end)) continue;
    out.push({ id: e.id, title: e.summary || "Busy", start, end, allDay });
  }
  return { events: out };
}

// Remove every our gym event we created (used when a trainer disconnects).
export async function removeAllApolloEvents(email: string, token: string) {
  const sstore = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const links = lstore();
  const { blobs } = await sstore.list();
  let calls = 0;
  for (const b of blobs) {
    if (calls >= MAX_CALLS_PER_SYNC) break;
    const s: any = await sstore.get(b.key, { type: "json" });
    if (!s || s.trainerEmail !== email) continue;
    const link: any = await links.get(s.id, { type: "json" });
    if (!link) continue;
    if (!link.deleted) {
      calls++;
      await gcal(token, "DELETE", `${CAL}/${eventIdFor(s.id)}`);
    }
    await links.delete(s.id);
  }
}
