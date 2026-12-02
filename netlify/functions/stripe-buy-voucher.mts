import { getStripe, VOUCHER_PACKAGES, DUET_PACKAGES, SHORT_PACKAGES, amountWithCardSurcharge } from "./_lib/stripe.mts";
import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { json } from "./_lib/auth.mts";
import { maybeNotifyUpsell } from "./_lib/trainerUpsell.mts";
import type { Config } from "@netlify/functions";

// Trainer-only: charges the trainer's saved payment method for a voucher
// package and adds the sessions to their balance immediately on success.
// Voucher pricing/pages are never shown publicly — this endpoint mirrors that
// by rejecting anyone who isn't signed in as a trainer.
export default async (req: Request) => {
if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

const actor = await resolveBillingActor(req, getPreferredRole(req) || "trainer");
if (!actor || actor.kind !== "trainer") return json({ error: "Not signed in." }, { status: 401 });

let body: any;
try {
body = await req.json();
} catch {
return json({ error: "Invalid request." }, { status: 400 });
}

const isDuet = body?.type === "duet"; const isShort = body?.type === "short"; const pkg = isShort ? SHORT_PACKAGES[body?.package] : isDuet ? DUET_PACKAGES[body?.package] : VOUCHER_PACKAGES[body?.package];
if (!pkg) return json({ error: "Unknown voucher package." }, { status: 400 });

const customerId = actor.record.stripeCustomerId;
const paymentMethodId = actor.record.stripePaymentMethodId;
if (!customerId || !paymentMethodId) {
return json({ error: "Add a payment method before buying a package." }, { status: 400 });
}

const stripe = getStripe();
const amount = amountWithCardSurcharge(pkg.amountCents, actor.record.paymentMethodType);
const isBank = actor.record.paymentMethodType === "us_bank_account";

// Store credit an admin granted this trainer (e.g. for pay-as-you-go sessions they want
// put toward a package). It comes off the price first; only the remainder is charged.
const creditAvailable = Math.max(0, Number(actor.record.purchaseCreditCents) || 0);
const creditApplied = Math.min(creditAvailable, amount);
const chargeAmount = amount - creditApplied;

try {
// Credit covers the whole package (or all but a sliver under Stripe's 50 cent minimum).
if (chargeAmount < 50) {
actor.record.purchaseCreditCents = creditAvailable - amount > 0 ? creditAvailable - amount : 0;
if (isShort) { actor.record.shortVoucherBalance = (actor.record.shortVoucherBalance || 0) + pkg.sessions; } else if (isDuet) { actor.record.duetVoucherBalance = (actor.record.duetVoucherBalance || 0) + pkg.sessions; } else { actor.record.voucherBalance = (actor.record.voucherBalance || 0) + pkg.sessions; }
actor.record.purchaseCreditLog = [...(actor.record.purchaseCreditLog || []), { at: Date.now(), type: "used", amountCents: Math.min(creditAvailable, amount), package: body.package }];
await actor.store.setJSON(actor.email, actor.record);
return json({ ok: true, voucherBalance: actor.record.voucherBalance, shortVoucherBalance: actor.record.shortVoucherBalance || 0, amountCharged: 0, creditApplied: Math.min(creditAvailable, amount), creditRemaining: actor.record.purchaseCreditCents });
}
const paymentIntent = await stripe.paymentIntents.create({
amount: chargeAmount,
currency: "usd",
customer: customerId,
payment_method: paymentMethodId,
// Name the payment type explicitly. Without this Stripe uses the account's default
// payment-method list, which does not include bank accounts, so a trainer paying by
// ACH got "us_bank_account is not allowed for this PaymentIntent".
payment_method_types: [isBank ? "us_bank_account" : "card"],
off_session: true,
confirm: true,
description: `${pkg.label} — ${actor.record.name || actor.email}`,
metadata: { kind: "voucher_purchase", type: isShort ? "short" : isDuet ? "duet" : "standard", package: body.package, sessions: String(pkg.sessions), trainerEmail: actor.email },
});

// A bank (ACH) debit is accepted as "processing" and clears in a few business days.
// The debit is real and was submitted, so credit the sessions now (and never ask the
// trainer to pay again). Anything else that isn't "succeeded" is a real failure.
const bankProcessing = isBank && paymentIntent.status === "processing";
if (paymentIntent.status !== "succeeded" && !bankProcessing) {
return json({ error: "Payment could not be completed. Please check your payment method." }, { status: 402 });
}

if (isShort) { actor.record.shortVoucherBalance = (actor.record.shortVoucherBalance || 0) + pkg.sessions; } else if (isDuet) { actor.record.duetVoucherBalance = (actor.record.duetVoucherBalance || 0) + pkg.sessions; } else { actor.record.voucherBalance = (actor.record.voucherBalance || 0) + pkg.sessions; }
if (creditApplied > 0) {
actor.record.purchaseCreditCents = creditAvailable - creditApplied;
actor.record.purchaseCreditLog = [...(actor.record.purchaseCreditLog || []), { at: Date.now(), type: "used", amountCents: creditApplied, package: body.package }];
}
await actor.store.setJSON(actor.email, actor.record);
// Past the Unlimited price in 30 days? Email hello@ so Josh can text them.
try { await maybeNotifyUpsell(actor.record, actor.store); } catch (e) { console.error("Upsell notify error:", e); }

return json({ ok: true, voucherBalance: actor.record.voucherBalance, shortVoucherBalance: actor.record.shortVoucherBalance || 0, amountCharged: chargeAmount, creditApplied, creditRemaining: actor.record.purchaseCreditCents || 0, bankPaymentProcessing: bankProcessing });
} catch (err: any) {
return json({ error: err?.message || "Payment failed." }, { status: 402 });
}
};

export const config: Config = { path: "/api/billing/buy-voucher" };
