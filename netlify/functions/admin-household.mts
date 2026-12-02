import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore } from "./_lib/tenant.mts";
import { adjustCredits } from "./_lib/credits.mts";
import type { Config } from "@netlify/functions";

// Staff tools for client accounts: link family/household members under one head
// (shared credits), grant or remove credits, set birthday for the birthday automation.
export default async (req: Request) => {
  const a = await requireAccess(req, "clients.edit");
  if (a instanceof Response) return a;
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const store = tstore("clients");
  const email = String(body.email || "").trim().toLowerCase();
  const rec: any = await store.get(email, { type: "json" });
  if (!rec) return json({ error: "Client not found." }, { status: 404 });

  if (body.action === "link") {
    const head: any = await store.get(String(body.headEmail || "").trim().toLowerCase(), { type: "json" });
    if (!head) return json({ error: "Household head not found." }, { status: 404 });
    if (head.email === rec.email) return json({ error: "Pick a different person." }, { status: 400 });
    rec.householdHead = head.email;
    head.householdMembers = Array.from(new Set([...(head.householdMembers || []), rec.email]));
    await store.setJSON(rec.email, rec); await store.setJSON(head.email, head);
    return json({ ok: true });
  }
  if (body.action === "unlink") {
    if (rec.householdHead) {
      const head: any = await store.get(rec.householdHead, { type: "json" });
      if (head) { head.householdMembers = (head.householdMembers || []).filter((e: string) => e !== rec.email); await store.setJSON(head.email, head); }
    }
    rec.householdHead = null; await store.setJSON(rec.email, rec);
    return json({ ok: true });
  }
  if (body.action === "credits") {
    const delta = Math.round(Number(body.delta) || 0);
    if (!delta || Math.abs(delta) > 500) return json({ error: "Enter a credit amount." }, { status: 400 });
    const r = await adjustCredits(email, delta, String(body.reason || (delta > 0 ? "Credits added by staff" : "Credits removed by staff")).slice(0, 120), "", a.email);
    if (r.ok && delta > 0) { const fresh: any = await store.get(email, { type: "json" }); fresh.creditsEverBought = true; await store.setJSON(email, fresh); }
    return r.ok ? json({ ok: true, balance: r.balance }) : json({ error: r.error }, { status: 400 });
  }
  if (body.action === "birthday") {
    const md = String(body.birthday || "");
    if (md && !/^\d{2}-\d{2}$/.test(md)) return json({ error: "Use MM-DD." }, { status: 400 });
    rec.birthday = md || null; await store.setJSON(email, rec);
    return json({ ok: true });
  }
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: "/api/admin/client-tools" };
