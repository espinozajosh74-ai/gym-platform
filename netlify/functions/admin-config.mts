import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { saveSecrets } from "./_lib/secrets.mts";
import dist from "../../distribution.json";
import { getConfig, saveConfig, DEFAULT_CONFIG } from "./_lib/tenant.mts";
import { TEMPLATES, templateList } from "./_lib/templates.mts";
import type { Config } from "@netlify/functions";

// Business settings + setup wizard backend. GET returns the current config and the
// starter templates. POST "save" merges a validated patch; "apply_template" loads a
// vertical's services/automations/cancellation defaults; "finish" marks setup done.
const str = (v: any, n = 200) => String(v ?? "").trim().slice(0, n);

export default async (req: Request) => {
  const a = await requireAccess(req, "settings");
  if (a instanceof Response) return a;
  if (req.method === "GET") return json({ config: { ...(await getConfig()), poweredByAvailable: !!(dist as any).poweredBy?.text }, templates: templateList() });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (body.action === "apply_template") {
    const t = TEMPLATES[String(body.id)];
    if (!t) return json({ error: "Unknown template." }, { status: 400 });
    return json({ ok: true, config: await saveConfig(t.patch) });
  }
  if (body.action === "finish") return json({ ok: true, config: await saveConfig({ setupComplete: true }) });
  if (body.action !== "save") return json({ error: "Unknown action." }, { status: 400 });

  const p = body.patch || {};
  const patch: any = {};
  if (p.business) {
    const b = p.business, o: any = {};
    for (const k of ["name", "shortName", "supportEmail", "phone", "address", "websiteUrl", "googleReviewUrl", "logoUrl"]) if (b[k] !== undefined) o[k] = str(b[k], 300);
    if (b.brandColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(b.brandColor)) o.brandColor = b.brandColor;
    if (b.theme === "dark" || b.theme === "light") o.theme = b.theme;
    if (["inter", "serif", "rounded"].includes(b.font)) o.font = b.font;
    if (b.homeHeadline !== undefined) o.homeHeadline = str(b.homeHeadline, 120);
    if (b.homeSub !== undefined) o.homeSub = str(b.homeSub, 240);
    if (typeof b.showPoweredBy === "boolean") o.showPoweredBy = b.showPoweredBy;
    if (b.accentColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(b.accentColor)) o.accentColor = b.accentColor;
    if (b.timezone !== undefined) { try { new Intl.DateTimeFormat("en-US", { timeZone: b.timezone }); o.timezone = b.timezone; } catch { return json({ error: "Unknown timezone." }, { status: 400 }); } }
    if (o.websiteUrl) o.websiteUrl = o.websiteUrl.replace(/\/$/, "");
    patch.business = o;
    if (o.phone !== undefined || o.address !== undefined) await saveSecrets({ ...(o.phone !== undefined ? { BUSINESS_PHONE: o.phone } : {}), ...(o.address !== undefined ? { BUSINESS_ADDRESS: o.address } : {}) });
    if (o.name) await saveSecrets({ BUSINESS_NAME: o.name }); // lets emails and messages use the gym's own name
    if (o.supportEmail && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.supportEmail)) await saveSecrets({ SUPPORT_EMAIL: o.supportEmail });
  }
  if (p.siteMode === "full" || p.siteMode === "plugin") patch.siteMode = p.siteMode;
  if (Array.isArray(p.embedOrigins)) {
    const out: string[] = [];
    for (const o of p.embedOrigins.slice(0, 20)) { try { const u = new URL(/^https?:\/\//.test(String(o)) ? String(o) : "https://" + String(o)); if (u.protocol === "https:") out.push(u.origin); } catch { /* skip */ } }
    patch.embedOrigins = out;
  }
  if (p.shop && Array.isArray(p.shop.items)) patch.shop = { items: p.shop.items.slice(0, 30).map((i: any, n: number) => {
    const kind = i.kind === "link" ? "link" : "credits";
    const url = String(i.url || "").trim().slice(0, 300);
    return { id: str(i.id || "item" + n, 30).replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "item" + n, title: str(i.title, 80), blurb: str(i.blurb, 160), kind,
      ...(kind === "credits" ? { credits: Math.max(1, Math.min(500, Math.round(Number(i.credits) || 1))), priceCents: Math.max(0, Math.round(Number(i.priceCents) || 0)) } : { url: /^\/[a-z0-9_\-./?=&]*$/i.test(url) ? url : "" }), active: i.active !== false };
  }).filter((i: any) => i.title && (i.kind === "credits" || i.url)) };
  if (p.vertical && ["pt_gym", "boutique_studio", "recovery", "mixed"].includes(p.vertical)) patch.vertical = p.vertical;
  if (p.cancellation) { const c = p.cancellation; patch.cancellation = { ...(c.lateCancelWindowMinutes !== undefined ? { lateCancelWindowMinutes: Math.max(0, Math.min(2880, Math.round(Number(c.lateCancelWindowMinutes) || 0))) } : {}), ...(typeof c.lateCancelUsesCredit === "boolean" ? { lateCancelUsesCredit: c.lateCancelUsesCredit } : {}), ...(typeof c.noShowUsesCredit === "boolean" ? { noShowUsesCredit: c.noShowUsesCredit } : {}) }; }
  if (p.booking) {
    const b = p.booking, o: any = {};
    if (b.windowDays !== undefined) o.windowDays = Math.max(1, Math.min(120, Math.round(Number(b.windowDays) || 30)));
    if (b.minNoticeMinutes !== undefined) o.minNoticeMinutes = Math.max(0, Math.min(10080, Math.round(Number(b.minNoticeMinutes) || 0)));
    if (b.slotStepMinutes !== undefined) o.slotStepMinutes = [15, 30, 60].includes(Number(b.slotStepMinutes)) ? Number(b.slotStepMinutes) : 30;
    for (const k of ["waitlistEnabled", "selfBookingEnabled"]) if (typeof b[k] === "boolean") o[k] = b[k];
    if (b.waitlistClaimMinutes !== undefined) o.waitlistClaimMinutes = Math.max(5, Math.min(1440, Math.round(Number(b.waitlistClaimMinutes) || 30)));
    if (["none", "credits", "credits_or_card"].includes(b.clientPays)) o.clientPays = b.clientPays;
    if (Array.isArray(b.services)) o.services = b.services.slice(0, 40).map((s: any, i: number) => ({
      id: str(s.id || "svc" + i, 30).replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "svc" + i, name: str(s.name, 80), kind: ["pt", "class", "recovery"].includes(s.kind) ? s.kind : "pt",
      durationMin: Math.max(10, Math.min(480, Math.round(Number(s.durationMin) || 60))), priceCents: Math.max(0, Math.round(Number(s.priceCents) || 0)), creditCost: Math.max(0, Math.round(Number(s.creditCost) || 1)),
      capacity: Math.max(1, Math.min(500, Math.round(Number(s.capacity) || 1))), active: s.active !== false, ...(s.externalUrl ? { externalUrl: str(s.externalUrl, 300) } : {}),
    })).filter((s: any) => s.name);
    patch.booking = o;
  }
  if (p.features && typeof p.features === "object") patch.features = Object.fromEntries(Object.keys(DEFAULT_CONFIG.features).filter((k) => typeof p.features[k] === "boolean").map((k) => [k, p.features[k]]));
  if (p.pipeline && Array.isArray(p.pipeline.stages)) patch.pipeline = { stages: p.pipeline.stages.map((s: any) => str(s, 24).toLowerCase().replace(/[^a-z0-9_]/g, "")).filter(Boolean).slice(0, 10) };
  return json({ ok: true, config: await saveConfig(patch) });
};
export const config: Config = { path: "/api/admin/config" };
