import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore } from "./_lib/tenant.mts";
import { adjustCredits } from "./_lib/credits.mts";
import type { Config } from "@netlify/functions";

// CSV import (the "switch from Mindbody / spreadsheets" path). The page parses the CSV
// in the browser and sends rows here; "preview" validates without writing, "import" writes.
// Imported clients are created as inactive-login records (status "imported") with their
// credits; they claim their account through the normal invite / forgot-password flow.
// Existing active accounts are never overwritten, only topped up when "mergeCredits" is on.

type Row = { name: string; email: string; phone?: string; credits?: number; birthday?: string; notes?: string };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(rows: any[]): { valid: Row[]; errors: { row: number; error: string }[] } {
  const valid: Row[] = [], errors: { row: number; error: string }[] = [];
  const seen = new Set<string>();
  rows.slice(0, 5000).forEach((r, i) => {
    const email = String(r.email || "").trim().toLowerCase();
    const name = String(r.name || [r.firstName, r.lastName].filter(Boolean).join(" ")).trim();
    if (!EMAIL.test(email)) return errors.push({ row: i + 2, error: "Missing or invalid email" });
    if (!name) return errors.push({ row: i + 2, error: "Missing name" });
    if (seen.has(email)) return errors.push({ row: i + 2, error: "Duplicate email in file" });
    seen.add(email);
    const bd = String(r.birthday || "").trim();
    const m = bd.match(/^(\d{1,2})[\/-](\d{1,2})(?:[\/-]\d{2,4})?$/) || bd.match(/^\d{4}-(\d{2})-(\d{2})$/);
    valid.push({ name: name.slice(0, 80), email, phone: String(r.phone || "").trim().slice(0, 30), credits: Math.max(0, Math.min(500, Math.round(Number(r.credits) || 0))), birthday: m ? `${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}` : undefined, notes: String(r.notes || "").slice(0, 300) });
  });
  return { valid, errors };
}

export default async (req: Request) => {
  const a = await requireAccess(req, "import");
  if (a instanceof Response) return a;
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  if (!Array.isArray(body.rows) || !body.rows.length) return json({ error: "No rows to import." }, { status: 400 });
  const { valid, errors } = clean(body.rows);
  const store = tstore("clients");
  const plan = { create: 0, existing: 0, credits: 0 };
  const existing = new Set<string>();
  for (const r of valid) { if (await store.get(r.email, { type: "json" })) { existing.add(r.email); plan.existing++; } else plan.create++; plan.credits += r.credits || 0; }
  if (body.action !== "import") return json({ ok: true, preview: true, plan, errors, sample: valid.slice(0, 8) });

  let created = 0, merged = 0;
  for (const r of valid) {
    if (existing.has(r.email)) {
      if (body.mergeCredits && r.credits) { await adjustCredits(r.email, r.credits, "Imported credits", "import", a.email); merged++; }
      continue;
    }
    await store.setJSON(r.email, {
      email: r.email, name: r.name, phone: r.phone || "", status: "imported", createdAt: Date.now(), importedAt: Date.now(), importedBy: a.email,
      credits: r.credits || 0, creditsEverBought: (r.credits || 0) > 0, ...(r.birthday ? { birthday: r.birthday } : {}), ...(r.notes ? { checkinNote: r.notes } : {}),
    });
    created++;
  }
  return json({ ok: true, created, merged, skipped: existing.size - merged, errors });
};
export const config: Config = { path: "/api/admin/import" };
