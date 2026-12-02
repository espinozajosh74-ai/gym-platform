import { tstore } from "./tenant.mts";

// Promo codes: percent or fixed-amount off, optional expiry, usage cap and
// one-use-per-client. Used by POS today; checkout pages can call
// /api/promo/check to price a code before paying.

export type Promo = {
  code: string; kind: "percent" | "amount"; value: number; // percent 1-100, or cents
  active: boolean; expiresAt: number | null; maxUses: number | null; uses: number; perClientOnce: boolean;
  appliesTo: "all" | "pos" | "booking"; note: string; createdAt: number; usedBy: string[];
};

export const normCode = (c: string) => String(c || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);

export async function getPromo(code: string): Promise<Promo | null> {
  return tstore("promos").get(normCode(code), { type: "json" });
}

export function evaluatePromo(p: Promo | null, subtotalCents: number, ctx: { email?: string; scope?: "pos" | "booking"; now?: number }): { ok: true; discountCents: number } | { ok: false; error: string } {
  const now = ctx.now || Date.now();
  if (!p || !p.active) return { ok: false, error: "That code isn't valid." };
  if (p.expiresAt && p.expiresAt < now) return { ok: false, error: "That code has expired." };
  if (p.maxUses !== null && p.uses >= p.maxUses) return { ok: false, error: "That code has been fully used." };
  if (p.appliesTo !== "all" && ctx.scope && p.appliesTo !== ctx.scope) return { ok: false, error: "That code doesn't apply here." };
  if (p.perClientOnce && ctx.email && p.usedBy.includes(ctx.email.toLowerCase())) return { ok: false, error: "You've already used that code." };
  const off = p.kind === "percent" ? Math.round(subtotalCents * Math.min(100, p.value) / 100) : p.value;
  return { ok: true, discountCents: Math.max(0, Math.min(subtotalCents, off)) };
}

export async function redeemPromo(code: string, email?: string): Promise<void> {
  const store = tstore("promos");
  const p: Promo | null = await store.get(normCode(code), { type: "json" });
  if (!p) return;
  p.uses++;
  if (email && !p.usedBy.includes(email.toLowerCase())) p.usedBy.push(email.toLowerCase());
  await store.setJSON(p.code, p);
}
