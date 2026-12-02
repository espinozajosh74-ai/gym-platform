import { getStripe } from "./_lib/stripe.mts";
import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// One-click self-service cancellation per our gym's confirmed policy: no
// refunds, and access continues through whatever's already been paid for —
// so this sets cancel_at_period_end rather than cancelling immediately.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const actor = await resolveBillingActor(req, getPreferredRole(req));
  if (!actor) return json({ error: "Not signed in." }, { status: 401 });

  const subscriptionId = actor.record.stripeSubscriptionId;
  if (!subscriptionId) return json({ error: "No active membership to cancel." }, { status: 400 });

  const stripe = getStripe();

  try {
    const subscription = await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
    });

    actor.record.cancelAtPeriodEnd = true;
    actor.record.currentPeriodEnd = (subscription as any).current_period_end
      ? (subscription as any).current_period_end * 1000
      : actor.record.currentPeriodEnd;
    await actor.store.setJSON(actor.email, actor.record);

    return json({ ok: true, cancelAtPeriodEnd: true, currentPeriodEnd: actor.record.currentPeriodEnd });
  } catch (err: any) {
    return json({ error: err?.message || "Could not cancel membership." }, { status: 400 });
  }
};

export const config: Config = { path: "/api/billing/cancel-membership" };
