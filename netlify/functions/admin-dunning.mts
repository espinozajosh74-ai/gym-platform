import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { allDunning, dunningAction, runDunning } from "./_lib/dunning.mts";
import { getConfig, saveConfig } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const a = await requireAccess(req, "billing");
  if (a instanceof Response) return a;
  if (req.method === "GET") {
    const rows = (await allDunning()).sort((x, y) => y.firstFailedAt - x.firstFailedAt);
    const cfg = await getConfig();
    return json({
      records: rows, settings: cfg.dunning,
      totals: { open: rows.filter((r) => r.status === "open" || r.status === "held").length, openCents: rows.filter((r) => r.status === "open" || r.status === "held").reduce((s, r) => s + r.amountCents, 0), recovered: rows.filter((r) => r.status === "recovered").length, recoveredCents: rows.filter((r) => r.status === "recovered").reduce((s, r) => s + r.amountCents, 0) },
    });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  if (body.action === "settings") {
    const d = body.settings || {};
    const days = Array.isArray(d.retryAfterDays) ? d.retryAfterDays.map(Number).filter((n: number) => n > 0 && n < 60).sort((x: number, y: number) => x - y).slice(0, 8) : undefined;
    const cfg = await saveConfig({ dunning: { ...(typeof d.enabled === "boolean" ? { enabled: d.enabled } : {}), ...(days ? { retryAfterDays: days } : {}), ...(d.holdAfterFailures ? { holdAfterFailures: Math.max(1, Math.min(10, Number(d.holdAfterFailures))) } : {}) } });
    return json({ ok: true, settings: cfg.dunning });
  }
  if (body.action === "run") return json({ ok: true, result: await runDunning() });
  if (["retry", "waive", "release_hold"].includes(body.action)) {
    const r = await dunningAction(String(body.id), body.action);
    return json(r, { status: r.ok ? 200 : 400 });
  }
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: "/api/admin/dunning" };
