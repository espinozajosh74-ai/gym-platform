import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { getConfig, saveConfig, tstore, ymdInTz } from "./_lib/tenant.mts";
import { periodFor, computePayroll } from "./_lib/payroll.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const a = await requireAccess(req, "payroll");
  if (a instanceof Response) return a;
  const cfg = await getConfig();
  if (req.method === "GET") {
    const u = new URL(req.url);
    const today = ymdInTz(Date.now(), cfg.business.timezone);
    const ref = u.searchParams.get("date") || today;
    const p = u.searchParams.get("start") && u.searchParams.get("end") ? { start: u.searchParams.get("start")!, end: u.searchParams.get("end")!, label: "Custom range" } : periodFor(ref, cfg.payroll.period);
    const data = await computePayroll(p.start, p.end);
    return json({ ...data, label: p.label, settings: cfg.payroll });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  if (body.action === "settings") {
    const s = body.settings || {};
    const next = await saveConfig({ payroll: {
      ...(["staff_commission", "facility_fee"].includes(s.mode) ? { mode: s.mode } : {}), ...(["weekly", "biweekly", "semi_monthly", "monthly"].includes(s.period) ? { period: s.period } : {}),
      ...(s.defaultCommissionPercent !== undefined ? { defaultCommissionPercent: Math.max(0, Math.min(100, Number(s.defaultCommissionPercent) || 0)) } : {}),
      ...(s.defaultFlatPerSessionCents !== undefined ? { defaultFlatPerSessionCents: Math.max(0, Math.round(Number(s.defaultFlatPerSessionCents) || 0)) } : {}),
    } });
    return json({ ok: true, settings: next.payroll });
  }
  if (body.action === "rate") {
    const email = String(body.trainerEmail || "").toLowerCase();
    if (!email) return json({ error: "Trainer required." }, { status: 400 });
    const pct = body.commissionPercent === "" || body.commissionPercent === null || body.commissionPercent === undefined ? null : Math.max(0, Math.min(100, Number(body.commissionPercent)));
    const flat = body.flatPerSessionCents === "" || body.flatPerSessionCents === null || body.flatPerSessionCents === undefined ? null : Math.max(0, Math.round(Number(body.flatPerSessionCents)));
    await tstore("pay-rates").setJSON(email, { trainerEmail: email, commissionPercent: pct, flatPerSessionCents: flat });
    return json({ ok: true });
  }
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: "/api/admin/payroll" };
