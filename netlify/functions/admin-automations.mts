declare const Netlify: any;

import { json } from "./_lib/auth.mts";
import { quoConfigured } from "./_lib/quo.mts";
import { requireAccess } from "./_lib/roles.mts";
import { getConfig, saveConfig, tstore, renderTemplate } from "./_lib/tenant.mts";
import { runAutomations } from "./_lib/automations.mts";
import { sendEmail } from "./_lib/mailer.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

const RULES = ["welcome", "win_back", "low_credits", "low_vouchers", "renewal_reminder", "birthday", "review_request", "noshow_recovery"];
const LABELS: Record<string, string> = { welcome: "Welcome new clients", win_back: "Win back quiet clients", low_credits: "Low session credits (clients)", low_vouchers: "Low voucher balance (trainers)", renewal_reminder: "Membership renewal reminder", birthday: "Birthday message", review_request: "Review request", noshow_recovery: "No-show recovery (leads)" };

export default async (req: Request) => {
  const a = await requireAccess(req, "automations");
  if (a instanceof Response) return a;
  const cfg = await getConfig();
  if (req.method === "GET") {
    const log = tstore("message-log");
    const { blobs } = await log.list();
    const rows = (await Promise.all(blobs.slice(0, 400).map((b) => log.get(b.key, { type: "json" })))).filter(Boolean) as any[];
    const since = Date.now() - 30 * 86400000;
    const stats: Record<string, { sent: number; failed: number; skipped: number }> = {};
    for (const r of rows) if (r.at >= since) { const s = (stats[r.kind] ||= { sent: 0, failed: 0, skipped: 0 }); if (r.status === "sent") s.sent++; else if (r.status === "failed") s.failed++; else s.skipped++; }
    return json({ rules: RULES.map((k) => ({ key: k, label: LABELS[k], ...cfg.automations[k], stats30d: stats[k] || { sent: 0, failed: 0, skipped: 0 } })), recent: rows.slice(0, 40), placeholders: ["firstName", "name", "business", "bookingUrl", "portalUrl", "reviewUrl", "credits", "renewDate", "sessions"], referrals: cfg.referrals, emailConfigured: !!env("RESEND_API_KEY"), smsConfigured: quoConfigured() });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  if (body.action === "save") {
    const k = String(body.key);
    if (!RULES.includes(k)) return json({ error: "Unknown rule." }, { status: 400 });
    const p = body.rule || {};
    const patch: any = {};
    if (typeof p.enabled === "boolean") patch.enabled = p.enabled;
    if (typeof p.subject === "string") patch.subject = p.subject.slice(0, 200);
    if (typeof p.body === "string") patch.body = p.body.slice(0, 5000);
    if (p.days !== undefined) patch.days = Math.max(1, Math.min(365, Number(p.days) || 1));
    if (p.sessions !== undefined) patch.sessions = Math.max(0, Math.min(100, Number(p.sessions) || 0));
    const next = await saveConfig({ automations: { [k]: patch } });
    return json({ ok: true, rule: next.automations[k] });
  }
  if (body.action === "referrals") {
    const p = body.referrals || {};
    const next = await saveConfig({ referrals: { ...(typeof p.enabled === "boolean" ? { enabled: p.enabled } : {}), ...(p.rewardCredits !== undefined ? { rewardCredits: Math.max(0, Math.min(20, Number(p.rewardCredits) || 0)) } : {}) } });
    return json({ ok: true, referrals: next.referrals });
  }
  if (body.action === "preview") {
    const r = await runAutomations({ dryRun: true, only: body.key || undefined });
    return json({ ok: true, wouldSend: r });
  }
  if (body.action === "test") {
    const k = String(body.key);
    const rule = cfg.automations[k];
    if (!rule) return json({ error: "Unknown rule." }, { status: 400 });
    const v = { business: cfg.business.name, firstName: "Alex", name: "Alex Sample", bookingUrl: `${cfg.business.websiteUrl}/schedule.html`, portalUrl: `${cfg.business.websiteUrl}/client-portal.html`, reviewUrl: cfg.business.googleReviewUrl || `${cfg.business.websiteUrl}/review.html`, credits: 1, renewDate: "next Friday", sessions: 3 };
    const r = await sendEmail({ to: a.email, transactional: true, kind: "test", subject: "[Test] " + renderTemplate(rule.subject, v), text: renderTemplate(rule.body, v) });
    return json({ ok: r.ok, status: r.status });
  }
  if (body.action === "run") return json({ ok: true, summary: await runAutomations({ only: body.key || undefined }) });
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: "/api/admin/automations" };
