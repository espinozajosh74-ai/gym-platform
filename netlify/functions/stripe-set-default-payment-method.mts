import { getStripe } from "./_lib/stripe.mts";
import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Called by the frontend right after Stripe.js confirms a SetupIntent (card or
// bank account saved). Marks that payment method as the customer's default so
// future automatic charges (voucher purchases, membership renewals, overage)
// know exactly what to bill, and records the type/last4 for display in the portal.
//
// Trainers must always keep a card on file. A saved card is therefore also
// remembered separately (cardPaymentMethodId / cardBrand / cardLast4). If the
// account's default is already a bank account (ACH), saving a card does NOT
// replace that default; the card is kept as the required card on file.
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

  const paymentMethodId = body?.paymentMethodId;
  if (!paymentMethodId) return json({ error: "Missing payment method." }, { status: 400 });

  const stripe = getStripe();
  const customerId = actor.record.stripeCustomerId;
  if (!customerId) return json({ error: "No Stripe customer on file." }, { status: 400 });

  const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
  if (pm.customer !== customerId) {
    return json({ error: "That payment method doesn't belong to this account." }, { status: 400 });
  }

  const isCard = pm.type === "card" && !!pm.card;
  if (isCard && pm.card) {
    actor.record.cardPaymentMethodId = paymentMethodId;
    actor.record.cardBrand = pm.card.brand;
    actor.record.cardLast4 = pm.card.last4;
  }

  const hasBankDefault =
    actor.record.paymentMethodType === "us_bank_account" && !!actor.record.stripePaymentMethodId;
  const keepBankDefault = isCard && hasBankDefault;

  if (!keepBankDefault) {
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });

    actor.record.stripePaymentMethodId = paymentMethodId;
    actor.record.paymentMethodType = pm.type;
    if (pm.type === "card" && pm.card) {
      actor.record.paymentMethodBrand = pm.card.brand;
      actor.record.paymentMethodLast4 = pm.card.last4;
    } else if (pm.type === "us_bank_account" && pm.us_bank_account) {
      actor.record.paymentMethodBrand = pm.us_bank_account.bank_name || "Bank account";
      actor.record.paymentMethodLast4 = pm.us_bank_account.last4;
    }
  }

  await actor.store.setJSON(actor.email, actor.record);

  return json({ ok: true, type: pm.type, defaultUnchanged: keepBankDefault });
};

export const config: Config = { path: "/api/billing/set-default" };
