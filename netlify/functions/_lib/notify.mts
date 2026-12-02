declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { env } from "./secrets.mts";

// Team notifications ("you have a new lead / submission / client").
// Every alert on the site goes through notifyTeam() so the recipient list
// lives in one place. Default recipients are below; to change them without a
// code change, set the Netlify env var TEAM_NOTIFY_EMAILS to a comma-separated
// list (e.g. ", ").
// Never throws and waits at most ~6s, so an email hiccup can't break a form,
// checkout or Stripe webhook.
export const HELLO = "";
const DEFAULT_TEAM = () => [env("SUPPORT_EMAIL") || ""].filter(Boolean);

export function teamEmails(): string[] {
  const raw = env("TEAM_NOTIFY_EMAILS");
  const list = typeof raw === "string"
    ? raw.split(",").map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@"))
    : [];
  return list.length ? Array.from(new Set(list)) : DEFAULT_TEAM();
}

// Admin Dashboard feed. Every team alert is also saved here so it shows in
// Admin -> Notifications (newest first). Keys sort newest-first.
export const NOTIFY_STORE = "admin-notifications";
export async function saveToFeed(subject: string, text: string): Promise<void> {
  try {
    const at = Date.now();
    const key = `n-${String(9999999999999 - at).padStart(13, "0")}-${Math.random().toString(36).slice(2, 8)}`;
    const clean = subject.replace(/^\[our gym\]\s*/, "");
    const kind = clean.includes(":") ? clean.split(":")[0].trim() : "Alert";
    await getStore({ name: NOTIFY_STORE, consistency: "strong" }).setJSON(key, { id: key, at, kind, subject: clean.slice(0, 200), text: text.slice(0, 4000) });
  } catch (err) {
    console.error("Notification feed write failed:", err);
  }
}

export async function notifyTeam(opts: { subject: string; text: string; replyTo?: string; to?: string[] }): Promise<boolean> {
  await saveToFeed(opts.subject, opts.text);
  const apiKey = env("RESEND_API_KEY");
  const to = (opts.to && opts.to.length ? opts.to : teamEmails()).filter(Boolean);
  if (!apiKey || !to.length) return false;
  const from = env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to,
        ...(opts.replyTo && opts.replyTo.includes("@") ? { reply_to: opts.replyTo } : {}),
        subject: opts.subject.slice(0, 200),
        text: opts.text,
      }),
      signal: controller.signal,
    });
    return res.ok;
  } catch (err) {
    console.error("Team notification failed:", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Pacific-time timestamp for alert emails, e.g. "Fri, Nov 20, 3:42 PM PT".
export function ptTime(ms: number = Date.now()): string {
  try {
    return new Date(ms).toLocaleString("en-US", {
      timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }) + " PT";
  } catch {
    return new Date(ms).toISOString();
  }
}
