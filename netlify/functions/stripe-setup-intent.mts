import { getStripe } from "./_lib/stripe.mts";
import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Creates (or reuses) a Stripe Customer for the signed-in trainer/client, then
// issues a SetupIntent so the frontend can collect a card or bank account with
// Stripe's Payment Element WITHOUT charging anything yet. This is step one of
// zero-click billing: save the payment method now, charge it automatically later.
//
// Optional ?type=card or ?type=bank limits what the Payment Element offers.
// Trainers are required to keep a card on file (even if their default is a bank
// account), so billing-setup.html asks for a card first (type=card) and then
// optionally a bank account (type=bank).
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const actor = await resolveBillingActor(req, getPreferredRole(req));
  if (!actor) return json({ error: "Not signed in." }, { status: 401 });

  const stripe = getStripe();
  let customerId = actor.record.stripeCustomerId;

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: actor.email,
      name: actor.record.name,
      metadata: { role: actor.kind },
    });
    customerId = customer.id;
    actor.record.stripeCustomerId = customerId;
    await actor.store.setJSON(actor.email, actor.record);
  }

  const requested = new URL(req.url).searchParams.get("type");
  const types: ("card" | "us_bank_account")[] =
    requested === "card" ? ["card"] : requested === "bank" ? ["us_bank_account"] : ["card", "us_bank_account"];

  const setupIntent = await stripe.setupIntents.create({
    customer: customerId,
    payment_method_types: types,
    ...(types.includes("us_bank_account")
      ? { payment_method_options: { us_bank_account: { verification_method: "automatic" as const } } }
      : {}),
  });

  return json({ clientSecret: setupIntent.client_secret, customerId });
};

export const config: Config = { path: "/api/billing/setup-intent" };
