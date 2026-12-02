import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { getStripe, MEMBERSHIP_PLANS, amountWithCardSurcharge } from "./_lib/stripe.mts";
import { maybeIssueReferralCredit } from "./_lib/referrals.mts";
import type { Config } from "@netlify/functions";

// Admin-only. Turns a trainer's pay-as-you-go session charges into a credit on
// their Stripe customer balance, so the credit is applied automatically to
// their Unlimited membership invoice (the trainer only pays the difference)
// and nobody has to be refunded.
//
//   POST { email, since?: "YYYY-MM-DD", confirm?: boolean }
//   confirm omitted/false -> preview only, nothing changes.
//   confirm true          -> issues the credit (once per charge, never twice).
const TZ_OFFSET_FALLBACK_MS = 8 * 60 * 60 * 1000; // Pacific, close enough for a month boundary

function monthStartMs(): number {
  const now = new Date(Date.now() - TZ_OFFSET_FALLBACK_MS);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) + TZ_OFFSET_FALLBACK_MS;
}

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const confirm = body?.confirm === true;
  if (!email) return json({ error: "A trainer email is required." }, { status: 400 });

  let since = monthStartMs();
  if (typeof body?.since === "string" && body.since) {
    const d = new Date(body.since + "T00:00:00Z");
    if (isNaN(d.getTime())) return json({ error: "Invalid start date." }, { status: 400 });
    since = d.getTime();
  }

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record: any = await store.get(email, { type: "json" });
  if (!record) return json({ error: "No trainer found with that email." }, { status: 404 });
  const customerId = record.stripeCustomerId;
  if (!customerId) return json({ error: "This trainer has no Stripe customer on file yet." }, { status: 400 });

  const stripe = getStripe();

  // Every pay-as-you-go session charge for this trainer since the start date.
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

  const alreadyCredited = new Set<string>(record.unlimitedCreditedIntents || []);
  const charges = found
    .filter((pi) => pi.created * 1000 >= since)
    .map((pi) => {
      const refunded = (pi.latest_charge as any)?.amount_refunded || 0;
      return {
        id: pi.id,
        when: pi.created * 1000,
        description: pi.description || "",
        paidCents: (pi.amount_received || pi.amount) - refunded,
        alreadyCredited: alreadyCredited.has(pi.id),
      };
    })
    .filter((c) => c.paidCents > 0)
    .sort((a, b) => a.when - b.when);

  const creditable = charges.filter((c) => !c.alreadyCredited);
  const creditCents = creditable.reduce((s, c) => s + c.paidCents, 0);

  const customer: any = await stripe.customers.retrieve(customerId);
  const currentBalanceCents = customer?.balance || 0; // negative = credit the customer already has

  const plan = MEMBERSHIP_PLANS.unlimited;
  // Founding Trainer rate is retired: Unlimited is $1,100/mo (+1.5% if card) for everyone.
  const founding = false;
  const priceCents = amountWithCardSurcharge(plan.amountCents, record.paymentMethodType);
  const totalCreditCents = creditCents + Math.max(0, -currentBalanceCents);
  const firstInvoiceCents = Math.max(0, priceCents - totalCreditCents);

  const summary = {
    trainer: record.name || email,
    email,
    since,
    paymentMethodType: record.paymentMethodType || null,
    membershipStatus: record.membershipStatus || null,
    foundingRate: founding,
    unlimitedPriceCents: priceCents,
    charges,
    creditToIssueCents: creditCents,
    existingCreditCents: Math.max(0, -currentBalanceCents),
    estimatedFirstInvoiceCents: firstInvoiceCents,
  };

  if (!confirm) return json({ ok: true, preview: true, ...summary });

  if (creditCents <= 0) return json({ error: "There is nothing left to credit for this trainer.", ...summary }, { status: 400 });

  // Negative amount = credit on the customer's balance. Stripe applies it to the
  // next invoice (the Unlimited subscription's first invoice) automatically.
  const txn: any = await stripe.customers.createBalanceTransaction(customerId, {
    amount: -creditCents,
    currency: "usd",
    description: `Credit for ${creditable.length} pay-as-you-go session charge(s), applied toward Unlimited Trainer Membership`,
    metadata: { kind: "unlimited_switch_credit", trainerEmail: email, issuedBy: session.email, intents: creditable.map((c) => c.id).join(",").slice(0, 480) },
  });

  record.unlimitedCreditedIntents = [...alreadyCredited, ...creditable.map((c) => c.id)];
  record.unlimitedCreditLog = [
    ...(record.unlimitedCreditLog || []),
    { at: Date.now(), by: session.email, amountCents: creditCents, balanceTransactionId: txn.id, intents: creditable.map((c) => c.id) },
  ];
  await store.setJSON(email, record);

  const issued = { ok: true, issued: true, creditCents, balanceTransactionId: txn.id, ...summary, creditToIssueCents: 0, existingCreditCents: summary.existingCreditCents + creditCents };
  if (!body?.startMembership) return json(issued);

  // Start the recurring Unlimited subscription for the trainer, same as if they
  // had clicked "Join Unlimited" in their own portal. The credit above is on the
  // customer balance, so Stripe nets it off the first invoice automatically and
  // charges the saved payment method only for the difference.
  if (record.stripeSubscriptionId && record.membershipStatus === "active") {
    return json({ ...issued, membershipStarted: false, membershipError: "This trainer already has an active membership. The credit is on their balance." });
  }
  const paymentMethodId = record.stripePaymentMethodId;
  if (!paymentMethodId) {
    return json({ ...issued, membershipStarted: false, membershipError: "No payment method on file. The credit is on their balance; the trainer needs to add one." });
  }

  try {
    const subscription: any = await stripe.subscriptions.create({
      customer: customerId,
      default_payment_method: paymentMethodId,
      items: [{
        price_data: {
          currency: "usd",
          product_data: { name: plan.label },
          unit_amount: amountWithCardSurcharge(plan.amountCents, record.paymentMethodType),
          recurring: { interval: "month" },
        },
      }],
      metadata: { kind: "membership", plan: "unlimited", accountEmail: email, accountKind: "trainer", startedBy: session.email },
      expand: ["latest_invoice.payment_intent"],
    });

    if (subscription.status !== "active" && subscription.status !== "trialing") {
      return json({ ...issued, membershipStarted: false, membershipError: "The first payment did not go through (status: " + subscription.status + "). The credit is still on their balance." }, { status: 402 });
    }

    record.stripeSubscriptionId = subscription.id;
    record.membershipStatus = "active";
    record.membershipPlan = "unlimited";
    record.cancelAtPeriodEnd = false;
    record.currentPeriodEnd = subscription.current_period_end ? subscription.current_period_end * 1000 : null;
    await store.setJSON(email, record);

    try { await maybeIssueReferralCredit(email); } catch (e) { console.error("Referral credit error:", e); }

    const inv = subscription.latest_invoice;
    return json({
      ...issued,
      membershipStarted: true,
      subscriptionId: subscription.id,
      chargedCents: inv?.amount_paid ?? null,
      nextBillingAt: record.currentPeriodEnd,
      recurring: true,
    });
  } catch (err: any) {
    return json({ ...issued, membershipStarted: false, membershipError: err?.message || "Could not start the membership. The credit is still on their balance." }, { status: 402 });
  }
};

export const config: Config = { path: "/api/admin/trainer-credit" };
