declare const Netlify: any;
import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { getConfig, tenantId, tstore } from "./_lib/tenant.mts";
import { quoConfigured } from "./_lib/quo.mts";
import dist from "../../distribution.json";
import type { Config } from "@netlify/functions";
import { env, refreshSecrets } from "./_lib/secrets.mts";

// Owner-only "platform" health page: what's configured, what's missing, how big the
// business is. Never returns secret values, only whether each is set.
async function count(name: string): Promise<number> { try { return (await tstore(name).list()).blobs.length; } catch { return 0; } }

export default async (req: Request) => {
  const a = await requireAccess(req, "settings");
  if (a instanceof Response) return a;
  await refreshSecrets();
  const cfg = await getConfig();
  const has = (k: string) => !!env(k);
  const checks = [
    { key: "SESSION_SECRET", label: "Login security secret", ok: has("SESSION_SECRET"), required: true, hint: "Required. Keeps logins secure." },
    { key: "STRIPE_SECRET_KEY", label: "Stripe payments", ok: has("STRIPE_SECRET_KEY"), required: true, hint: "Required for charging cards and subscriptions. Connect it in Setup > Payments." },
    { key: "STRIPE_WEBHOOK_SECRET", label: "Stripe webhook", ok: has("STRIPE_WEBHOOK_SECRET"), required: true, hint: "Required so payments and failures sync back." },
    { key: "RESEND_API_KEY", label: "Email sending (Resend, free tier)", ok: has("RESEND_API_KEY"), required: false, hint: "Needed for reminders, receipts, automations, waitlist offers." },
    { key: "QUO_API_KEY", label: "Text messages (Quo / OpenPhone)", ok: quoConfigured(), required: false, hint: "Optional. Adds SMS to waitlist offers and lead follow-up." },
    { key: "TEAM_NOTIFY_EMAILS", label: "Team alert recipients", ok: has("TEAM_NOTIFY_EMAILS"), required: false, hint: "Optional. Otherwise the defaults are used." },
    { key: "TENANT_ID", label: "Tenant ID", ok: has("TENANT_ID"), required: false, hint: "Leave unset for the default business. Set per deployment for another business." },
  ];
  const [trainers, clients, bookings, staff, offerings, pipeline, promos, sales] = await Promise.all(["trainers", "clients", "bookings", "staff", "offerings", "pipeline", "promos", "pos-sales"].map(count));
  // Update check: compare this install's version with the latest published by the seller (best effort, never blocks).
  let update: any = { current: (dist as any).version || "", latest: "", available: false };
  try {
    const r = await fetch(String((dist as any).licenseServer || "").replace(/\/$/, "") + "/version.json", { signal: AbortSignal.timeout(4000) });
    const v: any = await r.json();
    const num = (x: string) => String(x || "0").split(".").map((n) => parseInt(n, 10) || 0);
    const [c, l] = [num(update.current), num(v.version)];
    const newer = l[0] > c[0] || (l[0] === c[0] && (l[1] > c[1] || (l[1] === c[1] && l[2] > c[2])));
    update = { current: update.current, latest: String(v.version || ""), available: newer, notes: String(v.notes || "").slice(0, 300), guide: String(v.guide || "") };
  } catch { /* offline or no version file */ }
  return json({
    update, fresh: !!(dist as any).fresh, tenant: tenantId(), business: cfg.business.name, vertical: cfg.vertical, setupComplete: cfg.setupComplete, checks,
    counts: { trainers, clients, bookings, staff, offerings, pipelineLeads: pipeline, promos, posSales: sales },
    features: cfg.features, services: cfg.booking.services.filter((s) => s.active).length,
    setupSteps: [
      { label: "Business details", done: !!cfg.business.name && !!cfg.business.supportEmail },
      { label: "Services & prices", done: cfg.booking.services.some((s) => s.active) },
      { label: "Stripe connected", done: env("STRIPE_SECRET_KEY") },
      { label: "Email sending", done: env("RESEND_API_KEY") },
      { label: "Class schedule or trainer availability", done: offerings > 0 || (await count("availability")) > 0 },
      { label: "Team invited", done: staff > 0 },
    ],
  });
};
export const config: Config = { path: "/api/admin/platform" };
