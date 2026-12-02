import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { getStripe } from "./_lib/stripe.mts";
import type { Config } from "@netlify/functions";

// Admin-only. Turns a trainer's pay-as-you-go session charges into store credit
// (record.purchaseCreditCents) that comes off their next voucher package purchase
// (see stripe-buy-voucher.mts). No refund is issued. Each charge can only be
// credited once.
//
//   POST { email, since?: "YYYY-MM-DD" }                -> preview, nothing changes
//   POST { email, since?, confirm: true }               -> grants the credit
export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try { body = await req.json(); } catch { body = {}; }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) return json({ error: "A trainer email is required." }, { status: 400 });
  const confirm = body?.confirm === true;

  let since = 0;
  if (typeof body?.since === "string" && body.since) {
    const d = new Date(body.since + "T00:00:00Z");
    if (isNaN(d.getTime())) return json({ error: "Invalid start date." }, { status: 400 });
    since = d.getTime();
  }

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record: any = await store.get(email, { type: "json" });
  if (!record) return json({ error: "No trainer found with that email." }, { status: 404 });

  const stripe = getStripe();
  const found: any[] = [];
  let page: string | undefined;
  for (let i = 0; i < 5; i++) {
    const res: any = await stripe.paymentIntents.search({
      query: `metadata['trainerEmail']:'${email.replace(/'/g, "")}' AND metadata['kind']:'overage_session' AND status:'succeeded'`,
      limit: 100,
      expand: ["data.latest_charge"],
      ...(page ? { page } : {}),
    });
    found.push(...res.data);
    if (!res.has_more) break;
    page = res.next_page;
  }

  const done = new Set<string>([...(record.purchaseCreditedIntents || []), ...(record.unlimitedCreditedIntents || [])]);
  const charges = found
    .filter((pi) => pi.created * 1000 >= since)
    .map((pi) => ({
      id: pi.id,
      when: pi.created * 1000,
      description: pi.description || "",
      paidCents: (pi.amount_received || pi.amount) - ((pi.latest_charge as any)?.amount_refunded || 0),
      alreadyCredited: done.has(pi.id),
    }))
    .filter((c) => c.paidCents > 0)
    .sort((a, b) => a.when - b.when);

  const creditable = charges.filter((c) => !c.alreadyCredited);
  const creditCents = creditable.reduce((s, c) => s + c.paidCents, 0);
  const summary = {
    trainer: record.name || email,
    email,
    charges,
    creditToGrantCents: creditCents,
    existingCreditCents: record.purchaseCreditCents || 0,
  };
  if (!confirm) return json({ ok: true, preview: true, ...summary });
  if (creditCents <= 0) return json({ error: "Nothing left to credit for this trainer.", ...summary }, { status: 400 });

  record.purchaseCreditCents = (record.purchaseCreditCents || 0) + creditCents;
  record.purchaseCreditedIntents = [...(record.purchaseCreditedIntents || []), ...creditable.map((c) => c.id)];
  record.purchaseCreditLog = [
    ...(record.purchaseCreditLog || []),
    { at: Date.now(), type: "granted", by: session.email, amountCents: creditCents, intents: creditable.map((c) => c.id) },
  ];
  await store.setJSON(email, record);

  return json({ ok: true, granted: true, creditGrantedCents: creditCents, purchaseCreditCents: record.purchaseCreditCents, trainer: summary.trainer });
};

export const config: Config = { path: "/api/admin/trainer-purchase-credit" };
