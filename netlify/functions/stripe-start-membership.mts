import { getStripe, MEMBERSHIP_PLANS, amountWithCardSurcharge } from "./_lib/stripe.mts";
import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { hasAcceptedCurrentWaiver } from "./_lib/waiver.mts";
import { json } from "./_lib/auth.mts";
import { maybeIssueReferralCredit } from "./_lib/referrals.mts";
import { claimFoundingSpot, isFoundingEligible, FOUNDING_TRAINER_AMOUNT_CENTS, FOUNDING_MONTHS } from "./_lib/founding.mts";
import type { Config } from "@netlify/functions";

// Creates a recurring Stripe Subscription for either the client-facing Training
// Membership ($999/mo) or the trainer-only Unlimited Membership ($1,100/mo).
// The card surcharge (if paying by card) is baked into the recurring price
// itself, so every future renewal bills correctly without extra logic.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const actor = await resolveBillingActor(req, getPreferredRole(req));
  if (!actor) return json({ error: "Not signed in." }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const plan = MEMBERSHIP_PLANS[body?.plan];
  if (!plan) return json({ error: "Unknown membership plan." }, { status: 400 });
  if (plan.appliesTo !== actor.kind) {
    return json({ error: "This membership isn't available for this account type." }, { status: 400 });
  }

  if (actor.record.stripeSubscriptionId && actor.record.membershipStatus === "active") {
    return json({ error: "You already have an active membership." }, { status: 400 });
  }

  // Training Membership means the CLIENT is physically receiving personal
  // training — gate on the liability waiver. The trainer-side Unlimited
  // Membership doesn't need this: it's the trainer prepaying for their own
  // session-delivery capacity, not a service the trainer personally receives.
  if (plan.appliesTo === "client" && !(await hasAcceptedCurrentWaiver(actor.email))) {
    return json({ error: "Please accept the liability waiver before joining.", code: "waiver_required" }, { status: 412 });
  }

  const customerId = actor.record.stripeCustomerId;
  const paymentMethodId = actor.record.stripePaymentMethodId;
  if (!customerId || !paymentMethodId) {
    return json({ error: "Add a payment method before starting a membership." }, { status: 400 });
  }

  const stripe = getStripe();
  const amount = amountWithCardSurcharge(plan.amountCents, actor.record.paymentMethodType);

  // RETIRED (Unlimited is $1,100/mo for everyone). Old rule: the first 5 Unlimited trainers pay $950/mo for
  // their first 12 months (a Stripe coupon that expires on its own).
  let foundingCouponId: string | null = null;
  if (body.plan === "unlimited" && actor.kind === "trainer") {
    try {
      if (false && (await isFoundingEligible("trainer", actor.email))) { // founding trainer rate retired
        const foundingAmount = amountWithCardSurcharge(FOUNDING_TRAINER_AMOUNT_CENTS, actor.record.paymentMethodType);
        const coupon = await stripe.coupons.create({
          amount_off: amount - foundingAmount, currency: "usd", duration: "repeating",
          duration_in_months: FOUNDING_MONTHS, max_redemptions: 1, name: "Founding Trainer rate ($950/mo for 12 months)",
        });
        foundingCouponId = coupon.id;
      }
    } catch (e) { console.error("Founding trainer coupon error:", e); }
  }

  try {
const product = await stripe.products.create({ name: plan.label, metadata: { kind: "membership", plan: body.plan } });
const subscription = await stripe.subscriptions.create({
      ...(foundingCouponId ? { coupon: foundingCouponId } : {}),
      customer: customerId,
      default_payment_method: paymentMethodId,
      items: [
        {
          price_data: {
            currency: "usd",
product: product.id,
            unit_amount: amount,
            recurring: { interval: "month" },
          },
        },
      ],
      metadata: { kind: "membership", plan: body.plan, accountEmail: actor.email, accountKind: actor.kind },
      expand: ["latest_invoice.payment_intent"],
    });

    const status = subscription.status;
const piStatus = (subscription as any).latest_invoice?.payment_intent?.status;
const bankPending = status === "incomplete" && piStatus === "processing";
if (status !== "active" && status !== "trialing" && !bankPending) {
      return json({ error: "Payment could not be completed. Please check your payment method." }, { status: 402 });
    }

    actor.record.stripeSubscriptionId = subscription.id;
    actor.record.membershipStatus = "active";
    actor.record.membershipPlan = body.plan;
    actor.record.cancelAtPeriodEnd = false;
    actor.record.currentPeriodEnd = (subscription as any).current_period_end
      ? (subscription as any).current_period_end * 1000
      : null;
    await actor.store.setJSON(actor.email, actor.record);

    // Trainer referral program: credit the referrer once Unlimited is paid.
    if (body.plan === "unlimited") {
      if (foundingCouponId) {
        try {
          await claimFoundingSpot("trainer", actor.email);
          actor.record.foundingTrainer = true;
          actor.record.foundingRateUntil = Date.now() + FOUNDING_MONTHS * 30 * 24 * 60 * 60 * 1000;
          await actor.store.setJSON(actor.email, actor.record);
        } catch (e) { console.error("Founding trainer error:", e); }
      }
      try { await maybeIssueReferralCredit(actor.email); } catch (e) { console.error("Referral credit error:", e); }
    }

    return json({ ok: true, membershipStatus: "active" });
  } catch (err: any) {
    return json({ error: err?.message || "Could not start membership." }, { status: 402 });
  }
};

export const config: Config = { path: "/api/billing/start-membership" };
