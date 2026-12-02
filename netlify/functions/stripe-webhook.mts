import { env as env } from "./_lib/secrets.mts";
import { getStore } from "@netlify/blobs";
import { getStripe, getWebhookSecret } from "./_lib/stripe.mts";
import { maybeIssueReferralCredit } from "./_lib/referrals.mts";
import { notifyTeam, ptTime } from "./_lib/notify.mts";
import { markOneTimePassPaid } from "./_lib/coldPlunge.mts";
import { recordInvoiceFailure, recordInvoiceRecovered } from "./_lib/dunning.mts";
import type { Config } from "@netlify/functions";
import { maybeIssueLicense } from "./_lib/license.mts";

// Stripe calls this directly (no session cookie involved) whenever something
// happens on an account: a saved payment method finishes verifying, a renewal
// succeeds or fails, or a subscription changes status. This is what keeps the
// portal's billing state in sync even when nothing in our own UI triggered it —
// e.g. a card declining on a monthly renewal three weeks after the trainer
// last opened the app.
async function findActorByCustomerId(customerId: string): Promise<{ store: ReturnType<typeof getStore>; email: string; record: any } | null> {
  const stripe = getStripe();
  const customer = await stripe.customers.retrieve(customerId);
  if (!customer || (customer as any).deleted) return null;

  const role = (customer as any).metadata?.role;
  const email = (customer as any).email;
  if (!email) return null;

  // Strong consistency: webhook handlers below do a read-modify-write on
  // this record (payment method sync, subscription status, paymentFailed
  // flag). Same eventual-consistency staleness risk as billing.mts's
  // resolveBillingActor and sessions.mts's billSession.
  const storeNames = role === "client" ? ["clients"] : role === "trainer" ? ["trainers"] : ["trainers", "clients"];
  for (const name of storeNames) {
    const store = getStore({ name, consistency: "strong" });
    const record = await store.get(email, { type: "json" });
    if (record) return { store, email, record };
  }
  return null;
}

// The four independent client-facing recurring subscriptions this app can
// track on one client record: the shared Training/Unlimited slot
// (stripeSubscriptionId) plus three standalone add-ons (Cold Plunge,
// Contrast Therapy, Small Group). Listed here so the event handlers below
// can loop over them instead of repeating the same four-way if/else chain
// in every case block.
const SUBSCRIPTION_SLOTS = [
  { idField: "stripeSubscriptionId", statusField: "membershipStatus", cancelField: "cancelAtPeriodEnd", periodEndField: "currentPeriodEnd" },
  { idField: "coldPlungeSubscriptionId", statusField: "coldPlungeStatus", cancelField: "coldPlungeCancelAtPeriodEnd", periodEndField: "coldPlungeCurrentPeriodEnd" },
  { idField: "contrastTherapySubscriptionId", statusField: "contrastTherapyStatus", cancelField: "contrastTherapyCancelAtPeriodEnd", periodEndField: "contrastTherapyCurrentPeriodEnd" },
  { idField: "smallGroupSubscriptionId", statusField: "smallGroupStatus", cancelField: "smallGroupCancelAtPeriodEnd", periodEndField: "smallGroupCurrentPeriodEnd" },
  { idField: "nutritionSubscriptionId", statusField: "nutritionStatus", cancelField: "nutritionCancelAtPeriodEnd", periodEndField: "nutritionCurrentPeriodEnd" },
] as const;

// ---- Team alerts (new member, payment received, payment failed, cancellation) ----
// Sent to the team list in _lib/notify.mts. Alerts never block or fail the
// webhook: notifyTeam() never throws and each call is wrapped below.
const money = (cents: any) => `$${(Number(cents || 0) / 100).toFixed(2)}`;
function teamAlert(kind: string, p: { name?: string; email?: string; what?: string; amount?: string; extra?: string }) {
  const who = p.name || p.email || "A customer";
  const text = [
    `${kind}${p.what ? `: ${p.what}` : ""}`,
    "",
    `Name: ${p.name || "-"}`,
    `Email: ${p.email || "-"}`,
    p.amount ? `Amount: ${p.amount}` : null,
    p.extra || null,
    `Time: ${ptTime()}`,
    "",
    "Details: Admin -> Billing (" + (env("URL") || "") + "/admin-billing.html) or your Stripe dashboard.",
  ].filter((l) => l !== null).join("\n");
  return notifyTeam({ subject: `[${env("BUSINESS_NAME") || "our gym"}] ${kind}: ${who}${p.what ? ` (${p.what})` : ""}`, text, replyTo: p.email });
}
function invoiceWhat(invoice: any): string {
  const line = invoice?.lines?.data?.[0];
  return String(line?.description || line?.price?.nickname || "").replace(/^\d+\s*×\s*/, "").slice(0, 120);
}

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const signature = req.headers.get("stripe-signature");
  const rawBody = await req.text();

  const stripe = getStripe();
  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature || "", getWebhookSecret());
  } catch (err: any) {
    return new Response(`Webhook signature verification failed: ${err?.message}`, { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        // Seller side only: sells a license when the purchased product is flagged apollo_license=1.
        try { await maybeIssueLicense(event.data.object); } catch (e) { console.error("license issue failed:", e); }
        break;
      }
      case "setup_intent.succeeded": {
        const setupIntent = event.data.object as any;
        const customerId = setupIntent.customer;
        const paymentMethodId = setupIntent.payment_method;
        if (customerId && paymentMethodId) {
          const actor = await findActorByCustomerId(customerId);
          if (actor && !actor.record.stripePaymentMethodId) {
            // Only auto-set as default if nothing was explicitly chosen yet by
            // the frontend's own /api/billing/set-default call.
            const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
            await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: paymentMethodId } });
            actor.record.stripePaymentMethodId = paymentMethodId;
            actor.record.paymentMethodType = pm.type;
            if (pm.type === "card" && pm.card) {
              actor.record.paymentMethodBrand = pm.card.brand;
              actor.record.paymentMethodLast4 = pm.card.last4;
            } else if (pm.type === "us_bank_account" && pm.us_bank_account) {
              actor.record.paymentMethodBrand = pm.us_bank_account.bank_name || "Bank account";
              actor.record.paymentMethodLast4 = pm.us_bank_account.last4;
            }
            await actor.store.setJSON(actor.email, actor.record);
          }
        }
        break;
      }

      // Note: paymentFailed is a single shared "something needs attention"
      // flag across all of an account's subscriptions (Training/Unlimited
      // Membership, Cold Plunge, Contrast Therapy, and Small Group). It's a
      // coarse but honest signal — the portal should tell the client/trainer
      // to check their billing, not claim to know exactly which product
      // failed without more granular per-invoice tracking than this build has.
      case "invoice.payment_failed": {
        const invoice = event.data.object as any;
        const actor = await findActorByCustomerId(invoice.customer);
        if (actor) {
          actor.record.paymentFailed = true;
          actor.record.lastPaymentFailedAt = Date.now();
          await actor.store.setJSON(actor.email, actor.record);
        }
        try {
          await teamAlert("Payment failed", {
            name: invoice.customer_name || actor?.record?.name, email: invoice.customer_email || actor?.email,
            what: invoiceWhat(invoice), amount: money(invoice.amount_due),
            extra: "Stripe will retry automatically. Reach out so they can update their card in the portal.",
          });
        } catch {}
        // Dunning: remind the customer and track the failure until it is paid.
        try {
          await recordInvoiceFailure({
            id: invoice.id, email: invoice.customer_email || actor?.email, name: invoice.customer_name || actor?.record?.name,
            amountCents: invoice.amount_due || 0, description: invoiceWhat(invoice), error: invoice.last_finalization_error?.message,
            role: (await getStore("trainers").get(String(invoice.customer_email || actor?.email || "").toLowerCase()).catch(() => null)) ? "trainer" : "client",
          });
        } catch (e) { console.error("Dunning record error:", e); }
        break;
      }

      case "invoice.payment_succeeded": {
        const invoice = event.data.object as any;
        const actor = await findActorByCustomerId(invoice.customer);
        try { await recordInvoiceRecovered(invoice.id, invoice.customer_email || actor?.email); } catch (e) { console.error("Dunning recover error:", e); }
        if (actor) {
          actor.record.paymentFailed = false;
          for (const slot of SUBSCRIPTION_SLOTS) {
            if (invoice.subscription === actor.record[slot.idField]) {
              actor.record[slot.statusField] = "active";
              break;
            }
          }
          await actor.store.setJSON(actor.email, actor.record);
          // Trainer referral program: $250 to the referrer once this trainer's
          // Unlimited Membership is paid (idempotent; see _lib/referrals.mts).
          if (actor.record.membershipPlan === "unlimited") {
            try { await maybeIssueReferralCredit(actor.email); } catch (e) { console.error("Referral credit error:", e); }
          }
        }
        // First payment on a brand-new subscription = a new member.
        // (Monthly renewals are not alerted, to keep the inbox quiet.)
        if (invoice.billing_reason === "subscription_create") {
          try {
            await teamAlert("New member", {
              name: invoice.customer_name || actor?.record?.name, email: invoice.customer_email || actor?.email,
              what: invoiceWhat(invoice), amount: money(invoice.amount_paid),
            });
          } catch {}
        }
        break;
      }

      // One-time payments (PT Intro, cold plunge pass, gift
      // cards, trainer vouchers). Invoice payments are skipped here because
      // invoice.payment_succeeded above already covers them.
      // Requires "payment_intent.succeeded" to be enabled on the webhook
      // endpoint in the Stripe dashboard.
      case "payment_intent.succeeded": {
        const pi = event.data.object as any;
        if (pi.invoice) break;
        const md = pi.metadata || {};
        // These checkouts send their own "Paid" alert (with full details), so skip here.
        if (["pt_intro", "longevity_reset", "longevity_reset_installment"].includes(md.kind)) break;
        // Cold Plunge one-time pass: confirm the slot that was held during checkout.
        let slotNote = "";
        if (md.kind === "cold_plunge_onetime") {
          try {
            const r = await markOneTimePassPaid(md.date, md.time, pi.id, { name: md.name, email: md.email || pi.receipt_email });
            slotNote = r === "paid"
              ? `Cold plunge slot confirmed: ${md.date} ${md.time}`
              : r === "conflict"
                ? `ACTION NEEDED: payment came in after the 30-minute hold and ${md.date} ${md.time} was already rebooked. Move this guest to another time or refund.`
                : `Check the cold plunge schedule: no slot found for ${md.date} ${md.time}.`;
          } catch {}
        }
        try {
          await teamAlert("Payment received", {
            name: md.name || md.buyerName || md.clientName || md.trainerName || pi.shipping?.name || "",
            email: pi.receipt_email || md.email || md.buyerEmail || md.clientEmail || md.trainerEmail || "",
            what: String(pi.description || md.product || md.type || md.kind || "").slice(0, 120),
            amount: money(pi.amount_received || pi.amount),
            extra: slotNote || undefined,
          });
        } catch {}
        break;
      }

      case "customer.subscription.updated": {
        const subscription = event.data.object as any;
        const actor = await findActorByCustomerId(subscription.customer);
        if (!actor) break;
        for (const slot of SUBSCRIPTION_SLOTS) {
          if (actor.record[slot.idField] === subscription.id) {
            actor.record[slot.cancelField] = !!subscription.cancel_at_period_end;
            actor.record[slot.periodEndField] = subscription.current_period_end ? subscription.current_period_end * 1000 : null;
            actor.record[slot.statusField] = subscription.status === "active" || subscription.status === "trialing" ? "active" : subscription.status;
            await actor.store.setJSON(actor.email, actor.record);
            break;
          }
        }
        // Heads-up when someone clicks Cancel (access continues to period end).
        const prev = (event.data as any).previous_attributes || {};
        if (subscription.cancel_at_period_end && prev.cancel_at_period_end === false) {
          try {
            await teamAlert("Cancellation requested", {
              name: actor.record?.name, email: actor.email,
              what: String(subscription.items?.data?.[0]?.price?.nickname || "").slice(0, 120),
              extra: subscription.current_period_end ? `Access ends: ${ptTime(subscription.current_period_end * 1000)}. A quick call now can save the membership.` : undefined,
            });
          } catch {}
        }
        break;
      }

      case "customer.subscription.deleted": {
        const subscription = event.data.object as any;
        const actor = await findActorByCustomerId(subscription.customer);
        if (!actor) break;
        for (const slot of SUBSCRIPTION_SLOTS) {
          if (actor.record[slot.idField] === subscription.id) {
            actor.record[slot.statusField] = "none";
            actor.record[slot.cancelField] = false;
            actor.record[slot.idField] = null;
            await actor.store.setJSON(actor.email, actor.record);
            break;
          }
        }
        break;
      }
    }
  } catch (err) {
    // Log-and-succeed: a bug in our sync logic shouldn't make Stripe endlessly
    // retry the same webhook delivery.
    console.error("Stripe webhook handling error:", err);
  }

  return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "content-type": "application/json" } });
};

export const config: Config = { path: "/api/webhooks/stripe" };
