import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Read-only lookup so the Trainer/Client Portal can show "Visa •••• 4242" or
// "Chase Bank •••• 6789" without a fresh Stripe API call on every page load —
// this data is cached on the account record whenever the payment method changes.
//
// hasCard tells billing-setup.html whether a card is on file. Accounts whose
// default is a card (all accounts before card-required shipped) count as having
// one even if cardPaymentMethodId was never recorded.
export default async (req: Request) => {
  const actor = await resolveBillingActor(req, getPreferredRole(req));
  if (!actor) return json({ error: "Not signed in." }, { status: 401 });

  const r = actor.record;
  const hasCard = !!r.cardPaymentMethodId || (!!r.stripePaymentMethodId && r.paymentMethodType === "card");

  if (!r.stripePaymentMethodId) {
    return json({ hasPaymentMethod: false, hasCard });
  }

  return json({
    hasPaymentMethod: true,
    hasCard,
    type: r.paymentMethodType || null,
    brand: r.paymentMethodBrand || null,
    last4: r.paymentMethodLast4 || null,
    cardBrand: r.cardBrand || (r.paymentMethodType === "card" ? r.paymentMethodBrand || null : null),
    cardLast4: r.cardLast4 || (r.paymentMethodType === "card" ? r.paymentMethodLast4 || null : null),
  });
};

export const config: Config = { path: "/api/billing/payment-method" };
