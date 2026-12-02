import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { getConfig, tstore } from "./_lib/tenant.mts";
import { allCards, summarize, cardId, type Card } from "./_lib/pipeline.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const cfg = await getConfig();
  if (req.method === "GET") {
    const a = await requireAccess(req, "leads");
    if (a instanceof Response) return a;
    const cards = (await allCards()).sort((x, y) => y.updatedAt - x.updatedAt);
    return json({ cards, stages: cfg.pipeline.stages, summary: summarize(cards, cfg.pipeline.stages), me: a.email });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const a = await requireAccess(req, "leads.edit");
  if (a instanceof Response) return a;
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const store = tstore("pipeline");
  const now = Date.now();

  if (body.action === "create") {
    const name = String(body.name || "").trim(), email = String(body.email || "").trim().toLowerCase(), phone = String(body.phone || "").trim();
    if (!name || (!email && !phone)) return json({ error: "Name and an email or phone are required." }, { status: 400 });
    const id = cardId(email, phone, name);
    if (await store.get(id, { type: "json" })) return json({ error: "That lead already exists." }, { status: 409 });
    const c: Card = { id, name, email, phone, source: String(body.source || "Walk-in / referral").slice(0, 80), interest: String(body.interest || "").slice(0, 120), stage: "new", owner: a.email, valueCents: 0, createdAt: now, updatedAt: now, lastContactAt: null, apptAt: null, nextFollowUpAt: now + cfg.pipeline.followUpAfterHours * 3600000, notes: String(body.notes || "").slice(0, 1500), activity: [{ at: now, text: "Lead added by staff", by: a.email }] };
    await store.setJSON(id, c);
    return json({ ok: true, card: c });
  }
  const c: Card | null = await store.get(String(body.id || ""), { type: "json" });
  if (!c) return json({ error: "Lead not found." }, { status: 404 });
  const log = (text: string) => c.activity.push({ at: now, text, by: a.email });
  if (body.action === "move") {
    const stage = String(body.stage);
    if (![...cfg.pipeline.stages, "no_show"].includes(stage)) return json({ error: "Unknown stage." }, { status: 400 });
    log(`Moved ${c.stage} -> ${stage}`); c.stage = stage;
    if (stage === "contacted") { c.lastContactAt = now; c.nextFollowUpAt = now + 3 * 86400000; }
    if (stage === "booked" && body.apptAt) { c.apptAt = Number(body.apptAt) || null; c.nextFollowUpAt = null; }
    if (stage === "won") { c.valueCents = Math.max(0, Math.round(Number(body.valueDollars || 0) * 100)) || c.valueCents; c.nextFollowUpAt = null; }
    if (stage === "lost") { c.lostReason = String(body.reason || "").slice(0, 200); c.nextFollowUpAt = null; }
  } else if (body.action === "assign") { c.owner = body.owner ? String(body.owner) : null; log(`Assigned to ${c.owner || "nobody"}`); }
  else if (body.action === "note") { const t = String(body.text || "").trim().slice(0, 1000); if (!t) return json({ error: "Empty note." }, { status: 400 }); log(t); c.lastContactAt = body.contacted ? now : c.lastContactAt; }
  else if (body.action === "followup") { c.nextFollowUpAt = body.at ? Number(body.at) : null; log(c.nextFollowUpAt ? "Follow-up scheduled" : "Follow-up cleared"); }
  else if (body.action === "delete") { await store.delete(c.id); return json({ ok: true, deleted: true }); }
  else return json({ error: "Unknown action." }, { status: 400 });
  c.updatedAt = now;
  await store.setJSON(c.id, c);
  return json({ ok: true, card: c });
};
export const config: Config = { path: "/api/admin/pipeline" };
