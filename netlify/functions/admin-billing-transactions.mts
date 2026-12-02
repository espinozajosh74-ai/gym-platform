import { getStore } from "@netlify/blobs";
import { getStripe } from "./_lib/stripe.mts";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Powers the admin Billing page's transaction log — pulls recent charges
// directly from Stripe rather than mirroring them into Blobs, so it's always
// exactly what Stripe actually processed (source of truth stays with Stripe).
// Each charge is also matched to the trainer (or client) who was charged, using the
// trainerEmail / clientEmail we stamp on the payment, falling back to the Stripe customer.
export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const stripe = getStripe();
  const charges = await stripe.paymentIntents.list({ limit: 50 });

  // Trainers: small set, load once so we can match by email or Stripe customer id.
  const trainerStore = getStore({ name: "trainers", consistency: "strong" });
  const byEmail = new Map<string, { name: string; email: string; type: string }>();
  const byCustomer = new Map<string, { name: string; email: string; type: string }>();
  try {
    const list = await trainerStore.list();
    const recs = await Promise.all(list.blobs.map((b: any) => trainerStore.get(b.key, { type: "json" }).catch(() => null)));
    for (const r of recs as any[]) {
      if (!r?.email) continue;
      const who = { name: r.name || r.email, email: r.email, type: "trainer" };
      byEmail.set(String(r.email).toLowerCase(), who);
      if (r.stripeCustomerId) byCustomer.set(r.stripeCustomerId, who);
    }
  } catch {
    // Name lookup is a nicety; the log still works without it.
  }

  const clientStore = getStore({ name: "clients", consistency: "strong" });
  const clientCache = new Map<string, { name: string; email: string; type: string } | null>();
  const lookupClient = async (email: string) => {
    const key = email.toLowerCase();
    if (clientCache.has(key)) return clientCache.get(key)!;
    let who: { name: string; email: string; type: string } | null = null;
    try {
      const r: any = await clientStore.get(key, { type: "json" });
      if (r) who = { name: r.name || key, email: key, type: "client" };
    } catch {}
    clientCache.set(key, who);
    return who;
  };

  const transactions = [];
  for (const pi of charges.data) {
    const md: any = pi.metadata || {};
    const customerId = typeof pi.customer === "string" ? pi.customer : (pi.customer as any)?.id;
    let chargedTo: { name: string; email: string; type: string } | null = null;
    const tEmail = String(md.trainerEmail || "").toLowerCase();
    if (tEmail && byEmail.has(tEmail)) chargedTo = byEmail.get(tEmail)!;
    if (!chargedTo && customerId && byCustomer.has(customerId)) chargedTo = byCustomer.get(customerId)!;
    if (!chargedTo) {
      const cEmail = String(md.clientEmail || (pi as any).receipt_email || "").toLowerCase();
      if (cEmail) chargedTo = byEmail.get(cEmail) || (await lookupClient(cEmail)) || { name: cEmail, email: cEmail, type: "guest" };
    }
    transactions.push({
      id: pi.id,
      amount: pi.amount,
      currency: pi.currency,
      status: pi.status,
      description: pi.description,
      created: pi.created * 1000,
      customerEmail: (pi as any).receipt_email || null,
      metadata: pi.metadata,
      chargedTo,
    });
  }

  return json({ transactions });
};

export const config: Config = { path: "/api/admin/billing/transactions" };
