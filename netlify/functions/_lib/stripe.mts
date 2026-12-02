import Stripe from "stripe";
import { env } from "./secrets.mts";

declare const Netlify: any;

let _stripe: Stripe | null = null;
let _stripeKey = "";

export function getStripe(): Stripe {
  const key = env("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured for this site.");
  if (_stripe && _stripeKey === key) return _stripe;
  _stripe = new Stripe(key, { apiVersion: "2024-06-20" });
  _stripeKey = key;
  return _stripe;
}

export function getWebhookSecret(): string {
  const secret = env("STRIPE_WEBHOOK_SECRET");
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured for this site.");
  return secret;
}

// our gym's confirmed pricing rule: ACH is fee-free, card carries a 1.5%
// service fee — real card processing runs ~3%, and our gym absorbs the
// other ~1.5% of that cost itself rather than passing the full amount to
// the client/trainer. This is baked into the actual charge/subscription
// amount at creation time so it shows correctly on every future statement
// and renewal, not just calculated for display.
export function amountWithCardSurcharge(baseAmountCents: number, paymentMethodType: string | null | undefined): number {
  if (paymentMethodType === "card") {
    return Math.round(baseAmountCents * 1.015);
  }
  return baseAmountCents;
}

export const VOUCHER_PACKAGES: Record<string, { sessions: number; amountCents: number; label: string }> = {
  "6": { sessions: 6, amountCents: 16800, label: "6-Session Package" },
  "12": { sessions: 12, amountCents: 32400, label: "12-Session Package" },
  "24": { sessions: 24, amountCents: 62400, label: "24-Session Package" },
};

export const OVERAGE_SESSION_AMOUNT_CENTS = 3000; export const DUET_PACKAGES: Record<string, { sessions: number; amountCents: number; label: string }> = { "1": { sessions: 1, amountCents: 4100, label: "Single Duet Session" }, "4": { sessions: 4, amountCents: 15200, label: "4-Pack Duet Sessions" } }; export const DUET_OVERAGE_SESSION_AMOUNT_CENTS = 4100;

// 30-minute sessions (Josh, Nov 23, 2026): $20 per session pay-as-you-go, or a
// 4-pack for $72 ($18/session). A session counts as 30-minute when it's booked
// for 30 minutes or less. Billed from its own balance (shortVoucherBalance), so
// 60-minute vouchers are never spent on a 30-minute session.
export const SHORT_SESSION_MAX_MINUTES = 30;
export const SHORT_PACKAGES: Record<string, { sessions: number; amountCents: number; label: string }> = { "4": { sessions: 4, amountCents: 7200, label: "4-Pack 30-Minute Sessions" } };
export const SHORT_OVERAGE_SESSION_AMOUNT_CENTS = 2000;

export const MEMBERSHIP_PLANS: Record<string, { amountCents: number; label: string; appliesTo: "client" | "trainer" }> = {
  training: { amountCents: 99900, label: "Personal Training Membership", appliesTo: "client" },
  unlimited: { amountCents: 110000, label: "Unlimited Trainer Membership", appliesTo: "trainer" },
};

export const COLD_PLUNGE_PLAN = { amountCents: 11500, label: "Cold Plunge Membership — Founders Rate" };

// Contrast Therapy — standalone client-facing monthly membership, same
// pattern as Cold Plunge (its own subscription field on the client record,
// not part of MEMBERSHIP_PLANS, since a client can hold any combination of
// Training / Cold Plunge / Contrast Therapy / Small Group at once).
export const CONTRAST_THERAPY_PLAN = { amountCents: 12000, label: "Contrast Therapy Membership" };

// Small Group Training — standalone client-facing monthly membership with
// two session-count tiers (client picks one; only one can be active at a
// time). Same standalone-field pattern as Cold Plunge/Contrast Therapy.
export const SMALL_GROUP_PLANS: Record<string, { sessions: number; amountCents: number; label: string }> = {
  "8": { sessions: 8, amountCents: 55000, label: "Small Group Training Membership — 8 Sessions/mo" },
  "12": { sessions: 12, amountCents: 76000, label: "Small Group Training Membership — 12 Sessions/mo" },
  // Longevity Lab tiers (current). Legacy "8"/"12" above stay so existing
  // members and grandfathered prices keep displaying/billing unchanged.
  "2x": { sessions: 8, amountCents: 34900, label: "Longevity Lab — 2x/week" },
  "3x": { sessions: 12, amountCents: 44900, label: "Longevity Lab — 3x/week" },
  unlimited: { sessions: 26, amountCents: 54900, label: "Longevity Lab — Unlimited (includes Nutrition Coaching)" },
};

// Tiers new members can join today.
export const ACTIVE_SMALL_GROUP_TIERS = ["2x", "3x", "unlimited"];

// PN1 Nutrition Coaching add-on (included free with Longevity Lab Unlimited).
export const NUTRITION_PLAN = { amountCents: 12900, label: "Nutrition Coaching (PN1) — Monthly" };
