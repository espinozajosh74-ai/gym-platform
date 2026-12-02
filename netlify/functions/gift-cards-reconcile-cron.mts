import { reconcileGiftCardPayments } from "./_lib/giftCards.mts";
import type { Config } from "@netlify/functions";

// Safety net: every 15 minutes, look for gift card payments in Stripe that
// succeeded but never turned into a card (buyer closed the tab right after
// paying, lost connection, etc.) and finish them. Payments newer than 3
// minutes are skipped so we don't race the buyer's own confirmation.
export default async () => {
  try {
    await reconcileGiftCardPayments(14, 3 * 60 * 1000);
  } catch (err) {
    console.error("Gift card reconcile failed:", err);
  }
  return new Response("ok");
};

export const config: Config = { schedule: "*/15 * * * *" };
