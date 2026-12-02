declare const Netlify: any;

import crypto from "node:crypto";
import { tstore } from "./tenant.mts";

// ---------------------------------------------------------------------------
// Secrets layer. env("NAME") works exactly like Netlify.env.get("NAME") but
// ALSO falls back to values saved from the in-app setup wizard (stored in a
// private server-side blob store, never sent to the browser). A real Netlify
// environment variable always wins, so existing installs (Apollo) are
// unaffected. SESSION_SECRET is generated automatically on first run.
// ---------------------------------------------------------------------------

// Names the wizard / settings page is allowed to save.
export const SETTABLE = [
  "STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET",
  "RESEND_API_KEY", "RESEND_FROM", "QUO_API_KEY", "QUO_PHONE_NUMBER_ID", "QUO_WEBHOOK_SECRET",
  "TEAM_NOTIFY_EMAILS", "LICENSE_KEY", "SUPPORT_EMAIL", "BUSINESS_NAME", "BUSINESS_PHONE", "BUSINESS_ADDRESS", "EMAIL_DOMAIN_ID", "EMAIL_FROM_LOCAL",
] as const;

let cache: Record<string, string> = {};
let loadedAt = 0;
let refreshing = false;

let ok = false; // true once the store has been read successfully at least once

async function readStore(): Promise<Record<string, string>> {
  try { const v = ((await tstore("platform-secrets").get("secrets", { type: "json" })) as any) || {}; ok = true; return v; } catch { return {}; }
}

async function init() {
  cache = await readStore();
  // Only auto-generate when the store was actually readable (never invent a per-instance secret).
  if (ok && !cache.SESSION_SECRET && !Netlify?.env?.get?.("SESSION_SECRET")) {
    const generated = crypto.randomBytes(48).toString("base64url");
    try {
      await tstore("platform-secrets").setJSON("secrets", { ...cache, SESSION_SECRET: generated });
    } catch { /* fall through; re-read below */ }
    cache = await readStore(); // if two cold starts raced, both converge on whatever won
    if (!cache.SESSION_SECRET) cache.SESSION_SECRET = generated;
  }
  loadedAt = Date.now();
}
await init();

export function env(name: string): string | undefined {
  const fromEnv = Netlify?.env?.get?.(name);
  if (fromEnv) return fromEnv;
  // Refresh in the background (at most once a minute) so changes made in the
  // wizard reach warm function instances without a redeploy.
  if (!refreshing && (!ok || Date.now() - loadedAt > 60000)) {
    refreshing = true;
    readStore().then((c) => { cache = { ...c, SESSION_SECRET: c.SESSION_SECRET || cache.SESSION_SECRET }; loadedAt = Date.now(); }).finally(() => { refreshing = false; });
  }
  return cache[name] || undefined;
}

// Force a reload now (used by setup/health screens so they never show stale state).
export async function refreshSecrets(): Promise<void> {
  const c = await readStore();
  cache = { ...c, SESSION_SECRET: c.SESSION_SECRET || cache.SESSION_SECRET };
  loadedAt = Date.now();
}

export async function saveSecrets(patch: Record<string, string>): Promise<string[]> {
  const current = await readStore();
  const saved: string[] = [];
  for (const k of Object.keys(patch)) {
    if (!(SETTABLE as readonly string[]).includes(k)) continue;
    const v = String(patch[k] ?? "").trim();
    if (v) current[k] = v; else delete current[k];
    saved.push(k);
  }
  await tstore("platform-secrets").setJSON("secrets", current);
  cache = { ...current, SESSION_SECRET: current.SESSION_SECRET || cache.SESSION_SECRET };
  loadedAt = Date.now();
  return saved;
}

// Which settable secrets are present (never returns values).
export function secretStatus(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const k of SETTABLE) out[k] = !!env(k);
  return out;
}
