declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { env } from "./secrets.mts";

// Speed-to-lead texts through Quo (our gym line ).
// Two kinds, each turned on/off and edited at Admin -> Lead Texts:
//   lead       - someone fills out a client lead form (Reset, Book Now,
//                Corporate wellness). Sent right away. Once per number per 30 days.
//   assessment - someone books a free Longevity Assessment. Sent right away.
// Quiet hours: anything due between 9 PM and 8 AM Pacific goes out at 8 AM
// (lead-texts-cron.mts). Needs Netlify env var QUO_API_KEY. Never throws.
export const LEAD_TEXT_STORE = "lead-texts";
export const BOOKING_LINK = "";
const DEFAULT_NUMBER_ID = "PNLwRBGadE";
const QUIET_START = 21; // 9 PM Pacific
const QUIET_END = 8; // 8 AM Pacific

export type TextKind = "lead" | "assessment";
export const KINDS: TextKind[] = ["lead", "assessment"];
export const KIND_LABELS: Record<TextKind, string> = {
  lead: "New lead (form filled out)",
  assessment: "Assessment booked",
};

export const DEFAULT_TEMPLATES: Record<TextKind, string> = {
  lead: "Hi {first}, it's Coach Josh at " + (env("BUSINESS_NAME") || "our gym") + "! Thanks for reaching out about {program}. Grab a time for your free 15-min call here: {link} or just reply to this text with any questions. Reply STOP to opt out.",
  assessment: "Hi {first}, it's Coach Josh at " + (env("BUSINESS_NAME") || "our gym") + "! You're booked for your Longevity Assessment on {when}. Arrive 15 min early and I'll have a gift waiting for you. Any questions or anything I should know before we meet? Just reply here. Reply STOP to opt out.",
};

// Client lead forms (logLead source -> how it reads in the text).
export const LEAD_SOURCES: Record<string, string> = {
  "6-Week Longevity Reset": "the 6-Week Longevity Reset",
  "Book Now request": "training at " + (env("BUSINESS_NAME") || "our gym") + "",
  "Contact form": "" + (env("BUSINESS_NAME") || "our gym") + "",
  "Corporate wellness form": "corporate wellness at " + (env("BUSINESS_NAME") || "our gym") + "",
  // Request form on a staff coach's page (/trainers/<slug>). Independent trainers' requests never reach here.
  "Coach page request": "personal training at " + (env("BUSINESS_NAME") || "our gym") + "",
};
export const ASSESSMENT_SOURCE = "Longevity Assessment (free)";

const store = () => getStore({ name: LEAD_TEXT_STORE, consistency: "strong" });

export type KindSettings = { enabled: boolean; template: string };
export type TextSettings = Record<TextKind, KindSettings>;

export async function getTextSettings(): Promise<TextSettings> {
  const s: any = (await store().get("settings", { type: "json" }).catch(() => null)) || {};
  const out: any = {};
  for (const k of KINDS) {
    // Older single-message settings ({enabled, template}) map to "lead".
    const src = s[k] || (k === "lead" && typeof s.enabled === "boolean" ? s : {});
    out[k] = {
      enabled: src.enabled === true,
      template: typeof src.template === "string" && src.template.trim() ? src.template : DEFAULT_TEMPLATES[k],
    };
  }
  return out as TextSettings;
}

export async function saveTextSettings(kind: TextKind, patch: Partial<KindSettings>): Promise<TextSettings> {
  const cur = await getTextSettings();
  const next: any = { ...cur };
  next[kind] = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : cur[kind].enabled,
    template: typeof patch.template === "string" && patch.template.trim() ? patch.template.trim().slice(0, 600) : cur[kind].template,
  };
  await store().setJSON("settings", { ...next, updatedAt: Date.now() });
  return next;
}

export function quoConfigured(): boolean {
  return !!env("QUO_API_KEY");
}

export function toE164(phone: any): string | null {
  const d = String(phone || "").replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d[0] === "1") return `+${d}`;
  return null;
}

export function ptHour(ms: number = Date.now()): number {
  const h = Number(new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hour12: false }));
  return h % 24;
}
export function inQuietHours(ms: number = Date.now()): boolean {
  const h = ptHour(ms);
  return h >= QUIET_START || h < QUIET_END;
}

export function renderTemplate(template: string, v: { name?: string; program?: string; when?: string }): string {
  const first = (v.name || "").trim().split(/\s+/)[0] || "there";
  return template
    .replace(/\{first\}/g, first)
    .replace(/\{program\}/g, v.program || "" + (env("BUSINESS_NAME") || "our gym") + "")
    .replace(/\{when\}/g, v.when || "your scheduled time")
    .replace(/\{link\}/g, BOOKING_LINK)
    .slice(0, 1600);
}

// Low-level send. Returns { ok, status, error }.
export async function sendQuoText(to: string, content: string): Promise<{ ok: boolean; status: number; error: string | null }> {
  const key = env("QUO_API_KEY");
  if (!key) return { ok: false, status: 0, error: "QUO_API_KEY is not set in Netlify." };
  const from = env("QUO_PHONE_NUMBER_ID") || DEFAULT_NUMBER_ID;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch("https://api.quo.com/messages", {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json", "Quo-Api-Version": "2026-03-30" },
      body: JSON.stringify({ content, from, to: [to] }),
      signal: controller.signal,
    });
    if (res.ok) return { ok: true, status: res.status, error: null };
    let msg = "";
    try { const j: any = await res.json(); msg = j?.title || j?.message || j?.errors?.[0]?.message || ""; } catch {}
    return { ok: false, status: res.status, error: msg || `Quo returned ${res.status}` };
  } catch (err: any) {
    return { ok: false, status: 0, error: err?.name === "AbortError" ? "Quo timed out" : err?.message || "Send failed" };
  } finally {
    clearTimeout(timer);
  }
}

async function logResult(entry: any) {
  const at = Date.now();
  const key = `log:${String(9999999999999 - at).padStart(13, "0")}:${Math.random().toString(36).slice(2, 6)}`;
  try { await store().setJSON(key, { ...entry, at }); } catch {}
}

async function deliver(kind: TextKind, to: string, content: string, meta: { name?: string; source?: string; program?: string }): Promise<string> {
  const s = store();
  const r = await sendQuoText(to, content);
  if (r.ok) {
    await s.setJSON(`sent:${kind}:${to}`, { at: Date.now() });
  }
  await logResult({ kind, to, name: meta.name || "", source: meta.source || meta.program || "", result: r.ok ? "sent" : `failed: ${r.error}` });
  return r.ok ? "sent" : "failed";
}

// Main entry: send (or hold overnight) one text of the given kind.
export async function autoText(kind: TextKind, v: { name?: string; phone?: any; program?: string; source?: string; when?: string }): Promise<string> {
  try {
    const settings = await getTextSettings();
    if (!settings[kind].enabled) return "skipped:off";
    if (!quoConfigured()) return "skipped:not-configured";
    const to = toE164(v.phone);
    if (!to) return "skipped:no-phone";
    const s = store();
    const now = Date.now();

    if (kind === "lead") {
      const last: any = await s.get(`sent:lead:${to}`, { type: "json" }).catch(() => null);
      if (last && now - Number(last.at || 0) < 30 * 86400000) return "skipped:recent";
    }

    const content = renderTemplate(settings[kind].template, v);
    if (inQuietHours()) {
      await s.setJSON(`queue:${kind}:${to}`, { kind, to, content, name: v.name || "", source: v.source || "", program: v.program || "", queuedAt: now, sendAfter: now });
      await s.setJSON(`sent:${kind}:${to}`, { at: now, queued: true });
      await logResult({ kind, to, name: v.name || "", source: v.source || v.program || "", result: "queued for 8 AM" });
      return "queued";
    }
    return await deliver(kind, to, content, v);
  } catch (err) {
    console.error("Auto text error:", err);
    return "error";
  }
}

// Called from logLead for every website lead.
export function autoTextForLead(lead: { name?: string; phone?: string; source?: string; status?: string; when?: string }): Promise<string> {
  const status = (lead.status || "new").toLowerCase();
  if (status !== "new") return Promise.resolve("skipped:status");
  const src = lead.source || "";
  if (src === ASSESSMENT_SOURCE) return autoText("assessment", { ...lead, program: "your Longevity Assessment" });
  if (LEAD_SOURCES[src]) return autoText("lead", { ...lead, program: LEAD_SOURCES[src] });
  return Promise.resolve("skipped:source");
}

// Sends texts held overnight (run by lead-texts-cron.mts every 30 min).
export async function flushQueuedTexts(): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  if (inQuietHours()) return out;
  const s = store();
  const { blobs } = await s.list({ prefix: "queue:" });
  const now = Date.now();
  for (const b of blobs) {
    const q: any = await s.get(b.key, { type: "json" }).catch(() => null);
    if (!q) { await s.delete(b.key); continue; }
    if (Number(q.sendAfter || 0) > now) continue;
    const r = await deliver(q.kind || "lead", q.to, q.content, q);
    if (r === "sent") out.sent++; else out.failed++;
    await s.delete(b.key);
  }
  return out;
}

export async function recentTexts(limit = 30): Promise<any[]> {
  const s = store();
  const { blobs } = await s.list({ prefix: "log:" });
  const keys = blobs.map((b: any) => b.key).sort().slice(0, limit);
  return (await Promise.all(keys.map((k: string) => s.get(k, { type: "json" }).catch(() => null)))).filter(Boolean);
}

// ---- Quo webhook (Quo -> /api/webhooks/quo) ----
// Created from Admin -> Lead Texts with one click, using QUO_API_KEY. Quo
// returns the signing secret only at creation; we keep it server-side in
// Blobs ("quo-webhooks" / "signing-key") so nobody has to copy it by hand.
export const WEBHOOK_URL = "" + (env("URL") || "") + "/api/webhooks/quo";
export const WEBHOOK_EVENTS = ["message.received", "call.missed", "call.summary.completed", "call.voicemail.completed"];
const hooksStore = () => getStore({ name: "quo-webhooks", consistency: "strong" });

async function quoApi(method: string, path: string, body?: any): Promise<{ ok: boolean; status: number; data: any; error: string | null }> {
  const key = env("QUO_API_KEY");
  if (!key) return { ok: false, status: 0, data: null, error: "QUO_API_KEY is not set in Netlify." };
  try {
    const res = await fetch(`https://api.quo.com${path}`, {
      method,
      headers: { Authorization: key, "Content-Type": "application/json", "Quo-Api-Version": "2026-03-30" },
      body: body ? JSON.stringify(body) : undefined,
    });
    let j: any = null;
    try { j = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, data: j?.data ?? j, error: res.ok ? null : (j?.title || j?.message || `Quo returned ${res.status}`) };
  } catch (err: any) {
    return { ok: false, status: 0, data: null, error: err?.message || "Request failed" };
  }
}

export async function webhookSigningKey(): Promise<string> {
  const fromEnv = String(env("QUO_WEBHOOK_SECRET") || "").trim();
  if (fromEnv) return fromEnv;
  const rec: any = await hooksStore().get("signing-key", { type: "json" }).catch(() => null);
  return rec?.key || "";
}

export async function webhookStatus(): Promise<{ connected: boolean; id?: string; events?: string[]; at?: number }> {
  const rec: any = await hooksStore().get("signing-key", { type: "json" }).catch(() => null);
  if (rec?.key) return { connected: true, id: rec.id, events: rec.events, at: rec.at };
  return { connected: !!String(env("QUO_WEBHOOK_SECRET") || "").trim() };
}

// Creates (or re-creates) our gym's webhook in Quo and stores its signing key.
export async function connectQuoWebhook(): Promise<{ ok: boolean; id?: string; error?: string }> {
  // Remove any earlier webhook pointing at our URL, so there's exactly one.
  const list = await quoApi("GET", "/webhooks");
  if (!list.ok) return { ok: false, error: list.error || "Could not reach Quo." };
  for (const w of Array.isArray(list.data) ? list.data : []) {
    if (w?.url === WEBHOOK_URL && w?.id) await quoApi("DELETE", `/webhooks/${encodeURIComponent(w.id)}`);
  }
  const created = await quoApi("POST", "/webhooks", { url: WEBHOOK_URL, events: WEBHOOK_EVENTS, resourceIds: ["*"], label: "" + (env("BUSINESS_NAME") || "our gym") + " website" });
  if (!created.ok || !created.data?.key) return { ok: false, error: created.error || "Quo didn't return a signing key." };
  await hooksStore().setJSON("signing-key", { key: created.data.key, id: String(created.data.id || ""), events: created.data.events || WEBHOOK_EVENTS, at: Date.now() });
  return { ok: true, id: String(created.data.id || "") };
}
