import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  // Strong consistency: this powers the dashboard's voucher balance and
  // membership status right after a purchase/cancel action — eventual
  // consistency was causing the "shows stale balance until you reload"
  // glitch seen in testing.
  const store = getStore({ name: "trainers", consistency: "strong" });
  const record = await store.get(session.email, { type: "json" });
  if (!record || record.status !== "active") {
    return json({ error: "Not signed in." }, { status: 401 });
  }

  // A credit/debit card on file is required for every trainer, even when their
  // default payment method is a bank account (ACH). Accounts whose default is a
  // card already satisfy this. Complimentary/test accounts (billingExempt) are
  // never asked for one.
  const hasCardOnFile =
    !!record.cardPaymentMethodId || (!!record.stripePaymentMethodId && record.paymentMethodType === "card");

  return json({
    name: record.name,
    email: record.email,
    voucherBalance: record.voucherBalance ?? 0,
    shortVoucherBalance: record.shortVoucherBalance ?? 0,
    duetVoucherBalance: record.duetVoucherBalance ?? 0,
    memberSince: record.createdAt,
    membershipStatus: record.membershipStatus ?? "none",
    cancelAtPeriodEnd: record.cancelAtPeriodEnd ?? false,
    currentPeriodEnd: record.currentPeriodEnd ?? null,
    paymentFailed: record.paymentFailed ?? false,
    // Surfaced here (in addition to the dedicated /api/trainers/auto-repurchase
    // endpoint) so the dashboard's Voucher Balance card can show what'll
    // happen on the next empty-balance session without a second fetch.
    autoRepurchasePackage: record.autoRepurchasePackage ?? null,
    // Drives the dashboard's mandatory-payment-method gate (and trainer-onboard.html's
    // post-activation redirect). True only when a card is on file (or the account is
    // complimentary), so a trainer with just a bank account is still sent to billing setup.
    hasPaymentMethod: hasCardOnFile || !!record.billingExempt,
    hasCardOnFile,
    paymentMethodType: record.paymentMethodType ?? null,
  });
};

export const config: Config = { path: "/api/trainers/me" };
