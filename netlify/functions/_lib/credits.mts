import { tstore } from "./tenant.mts";

// Client credit balance + audit ledger. Used when the tenant's booking.clientPays
// is "credits"/"credits_or_card", and by late-cancel / no-show forfeits.
// Read-modify-write on the client record with strong consistency (same
// reasoning as trainer voucher decrements elsewhere).

export async function getCredits(email: string): Promise<number> {
  const c: any = await tstore("clients").get(email.toLowerCase(), { type: "json" });
  return Math.max(0, Math.floor(c?.credits || 0));
}

export async function adjustCredits(
  email: string, delta: number, reason: string, ref = "", by = "system"
): Promise<{ ok: boolean; balance: number; error?: string }> {
  const key = email.toLowerCase();
  const store = tstore("clients");
  const c: any = await store.get(key, { type: "json" });
  if (!c) return { ok: false, balance: 0, error: "Client not found." };
  const cur = Math.max(0, Math.floor(c.credits || 0));
  if (cur + delta < 0) return { ok: false, balance: cur, error: "Not enough credits." };
  c.credits = cur + delta;
  await store.setJSON(key, c);
  const at = Date.now();
  await tstore("credit-ledger").setJSON(`${key}:${String(9999999999999 - at).padStart(13, "0")}:${Math.random().toString(36).slice(2, 6)}`,
    { email: key, delta, balance: c.credits, reason, ref, by, at });
  return { ok: true, balance: c.credits };
}

export async function ledgerFor(email: string, limit = 50): Promise<any[]> {
  const store = tstore("credit-ledger");
  const { blobs } = await store.list({ prefix: email.toLowerCase() + ":" });
  const out: any[] = [];
  for (const b of blobs.slice(0, limit)) { const v = await store.get(b.key, { type: "json" }); if (v) out.push(v); }
  return out;
}
