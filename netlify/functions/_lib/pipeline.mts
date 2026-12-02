import crypto from "node:crypto";
import { tstore, getConfig } from "./tenant.mts";

// Lead pipeline (a light CRM). Every website lead becomes a card the team works
// through: new -> contacted -> booked -> showed -> won / lost. Leads logged by
// _lib/leads.mts are mirrored here automatically (see upsertPipelineLead).

export type Card = {
  id: string; name: string; email: string; phone: string; source: string; interest: string; stage: string;
  owner: string | null; valueCents: number; createdAt: number; updatedAt: number; lastContactAt: number | null;
  apptAt: number | null; nextFollowUpAt: number | null; notes: string; activity: { at: number; text: string; by?: string }[]; lostReason?: string;
};

export function cardId(email: string, phone: string, name: string): string {
  const key = (email || phone.replace(/\D/g, "") || name).toLowerCase().trim();
  return "ld_" + crypto.createHash("sha1").update(key).digest("hex").slice(0, 14);
}

// Called from logLead(); never throws.
export async function upsertPipelineLead(l: { name?: string; email?: string; phone?: string; source?: string; interest?: string; details?: string; status?: string; amount?: string }): Promise<void> {
  try {
    const email = (l.email || "").toLowerCase(), phone = l.phone || "", name = l.name || "";
    if (!email && !phone) return;
    const cfg = await getConfig();
    if (!cfg.features.pipeline) return;
    const store = tstore("pipeline");
    const id = cardId(email, phone, name);
    const now = Date.now();
    const existing: Card | null = await store.get(id, { type: "json" });
    const paid = /^paid$/i.test(l.status || "");
    const amt = parseFloat(String(l.amount || "").replace(/[^0-9.]/g, ""));
    if (existing) {
      existing.updatedAt = now;
      existing.activity.push({ at: now, text: `${l.source || "Website"}${l.status ? " — " + l.status : ""}` });
      if (paid && existing.stage !== "won") { existing.stage = "won"; if (!isNaN(amt)) existing.valueCents = Math.round(amt * 100); }
      if (l.interest && !existing.interest) existing.interest = l.interest;
      await store.setJSON(id, existing);
      return;
    }
    const card: Card = {
      id, name, email, phone, source: l.source || "Website", interest: l.interest || "", stage: paid ? "won" : "new", owner: null,
      valueCents: !isNaN(amt) && paid ? Math.round(amt * 100) : 0, createdAt: now, updatedAt: now, lastContactAt: null, apptAt: null,
      nextFollowUpAt: now + cfg.pipeline.followUpAfterHours * 3600000, notes: (l.details || "").slice(0, 1500),
      activity: [{ at: now, text: `Lead created from ${l.source || "Website"}` }],
    };
    await store.setJSON(id, card);
  } catch (e) { console.error("pipeline upsert failed:", e); }
}

export async function allCards(): Promise<Card[]> {
  const store = tstore("pipeline");
  const { blobs } = await store.list();
  return (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as Card[];
}

export function summarize(cards: Card[], stages: string[], now = Date.now()) {
  const counts: Record<string, number> = {};
  for (const s of [...stages, "no_show"]) counts[s] = 0;
  for (const c of cards) counts[c.stage] = (counts[c.stage] || 0) + 1;
  const total = cards.length;
  const won = counts.won || 0, lost = counts.lost || 0;
  const reached = (stage: string) => { const order = stages; const i = order.indexOf(stage); return cards.filter((c) => c.stage === "no_show" ? i <= order.indexOf("booked") : order.indexOf(c.stage) >= i && c.stage !== "lost").length; };
  return {
    counts, total, wonValueCents: cards.filter((c) => c.stage === "won").reduce((s, c) => s + (c.valueCents || 0), 0),
    conversion: { leadToBooked: total ? reached("booked") / total : 0, bookedToShowed: reached("booked") ? reached("showed") / reached("booked") : 0, leadToWon: total ? won / total : 0 },
    needsFollowUp: cards.filter((c) => !["won", "lost"].includes(c.stage) && c.nextFollowUpAt && c.nextFollowUpAt < now).length,
    won, lost,
  };
}
