declare const Netlify: any;

import crypto from "node:crypto";
import { tstore, getConfig } from "./tenant.mts";
import { sendQuoText, quoConfigured, toE164, inQuietHours } from "./quo.mts";
import { env } from "./secrets.mts";

// ---------------------------------------------------------------------------
// Outbound email / SMS for the new features. No new paid services:
//   - Email goes through Resend (already configured for team alerts; free tier
//     covers 3,000 emails/month). Without RESEND_API_KEY, messages are logged
//     as "not_sent" and nothing breaks.
//   - SMS uses the existing Quo (OpenPhone) integration if configured.
// Every marketing/automation message honors the unsubscribe list and carries an
// unsubscribe link. Transactional messages (receipts, waitlist offers, dunning)
// set `transactional: true` and skip the unsubscribe check.
// ---------------------------------------------------------------------------

function unsubSecret(): string {
  return env("SESSION_SECRET") || "dev-secret";
}
export function unsubToken(email: string): string {
  return crypto.createHmac("sha256", unsubSecret()).update("unsub:" + email.toLowerCase()).digest("base64url").slice(0, 22);
}
export function unsubLink(base: string, email: string): string {
  return `${base.replace(/\/$/, "")}/api/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken(email)}`;
}
export async function isUnsubscribed(email: string): Promise<boolean> {
  return !!(await tstore("unsubscribes").get(email.toLowerCase(), { type: "json" }));
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
}
export function textToHtml(text: string): string {
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, "<br>");
}

export type SendResult = { ok: boolean; status: "sent" | "skipped_unsubscribed" | "not_configured" | "failed"; error?: string };

export async function sendEmail(opts: {
  to: string; subject: string; text: string; transactional?: boolean; kind?: string; replyTo?: string;
}): Promise<SendResult> {
  const to = (opts.to || "").trim().toLowerCase();
  if (!to.includes("@")) return { ok: false, status: "failed", error: "Bad address." };
  const cfg = await getConfig();
  if (!opts.transactional && (await isUnsubscribed(to))) return { ok: false, status: "skipped_unsubscribed" };

  let text = opts.text;
  if (!opts.transactional) {
    text += `\n\n--\nDon't want these emails? Unsubscribe: ${unsubLink(cfg.business.websiteUrl || "" + (env("URL") || "") + "", to)}`;
  }
  const apiKey = env("RESEND_API_KEY");
  let result: SendResult;
  if (!apiKey) {
    result = { ok: false, status: "not_configured" };
  } else {
    const from = env("RESEND_FROM") || `${cfg.business.name} <onboarding@resend.dev>`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from, to: [to], subject: opts.subject.slice(0, 200), text, html: textToHtml(text),
          reply_to: opts.replyTo || cfg.business.supportEmail || undefined,
        }),
        signal: controller.signal,
      });
      result = res.ok ? { ok: true, status: "sent" } : { ok: false, status: "failed", error: `HTTP ${res.status}` };
    } catch (e: any) {
      result = { ok: false, status: "failed", error: e?.message || "send failed" };
    } finally { clearTimeout(timer); }
  }
  await logMessage({ channel: "email", to, subject: opts.subject, kind: opts.kind || "other", status: result.status });
  return result;
}

export async function sendSms(opts: { to: string; text: string; kind?: string; transactional?: boolean }): Promise<SendResult> {
  const e164 = toE164(opts.to);
  if (!e164) return { ok: false, status: "failed", error: "Bad phone." };
  if (!quoConfigured()) { await logMessage({ channel: "sms", to: e164, subject: "", kind: opts.kind || "other", status: "not_configured" }); return { ok: false, status: "not_configured" }; }
  if (!opts.transactional && inQuietHours()) return { ok: false, status: "failed", error: "Quiet hours." };
  const r = await sendQuoText(e164, opts.text);
  const result: SendResult = r.ok ? { ok: true, status: "sent" } : { ok: false, status: "failed", error: r.error || "send failed" };
  await logMessage({ channel: "sms", to: e164, subject: "", kind: opts.kind || "other", status: result.status });
  return result;
}

async function logMessage(m: { channel: string; to: string; subject: string; kind: string; status: string }) {
  try {
    const at = Date.now();
    const key = `m-${String(9999999999999 - at).padStart(13, "0")}-${Math.random().toString(36).slice(2, 7)}`;
    await tstore("message-log").setJSON(key, { id: key, at, ...m });
  } catch { /* logging must never break sending */ }
}
