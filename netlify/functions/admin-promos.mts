import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore } from "./_lib/tenant.mts";
import { normCode, getPromo, evaluatePromo, type Promo } from "./_lib/promos.mts";
import type { Config } from "@netlify/functions";

// GET/POST /api/admin/promos  (staff with "promos" permission)
// GET     /api/promo/check?code=X&subtotal=NNNN   (public: prices a code, reveals nothing else)
export default async (req: Request) => {
  const url = new URL(req.url);
  if (url.pathname === "/api/promo/check") {
    const p = await getPromo(url.searchParams.get("code") || "");
    const r = evaluatePromo(p, Math.max(0, Number(url.searchParams.get("subtotal")) || 0), { email: url.searchParams.get("email") || undefined, scope: (url.searchParams.get("scope") as any) || undefined });
    return json(r.ok ? { ok: true, discountCents: r.discountCents } : { ok: false, error: r.error });
  }
  const a = await requireAccess(req, "promos");
  if (a instanceof Response) return a;
  const store = tstore("promos");
  if (req.method === "GET") {
    const { blobs } = await store.list();
    return json({ promos: (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean).sort((x: any, y: any) => y.createdAt - x.createdAt) });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const code = normCode(body.code);
  if (!code) return json({ error: "Enter a code (letters and numbers)." }, { status: 400 });
  if (body.action === "delete") { await store.delete(code); return json({ ok: true }); }
  const existing: Promo | null = await store.get(code, { type: "json" });
  if (body.action === "toggle") { if (!existing) return json({ error: "Not found." }, { status: 404 }); existing.active = !existing.active; await store.setJSON(code, existing); return json({ ok: true, promo: existing }); }
  const kind = body.kind === "amount" ? "amount" : "percent";
  const value = kind === "percent" ? Math.max(1, Math.min(100, Math.round(Number(body.value) || 0))) : Math.max(1, Math.round((Number(body.value) || 0) * 100));
  if (!value) return json({ error: "Enter a discount." }, { status: 400 });
  if (existing && body.action !== "update") return json({ error: "That code already exists." }, { status: 409 });
  const p: Promo = {
    code, kind, value, active: true, expiresAt: body.expiresAt ? Number(body.expiresAt) : null, maxUses: body.maxUses ? Math.max(1, Number(body.maxUses)) : null,
    uses: existing?.uses || 0, perClientOnce: body.perClientOnce !== false, appliesTo: ["pos", "booking"].includes(body.appliesTo) ? body.appliesTo : "all",
    note: String(body.note || "").slice(0, 200), createdAt: existing?.createdAt || Date.now(), usedBy: existing?.usedBy || [],
  };
  await store.setJSON(code, p);
  return json({ ok: true, promo: p });
};
export const config: Config = { path: ["/api/admin/promos", "/api/promo/check"] };
