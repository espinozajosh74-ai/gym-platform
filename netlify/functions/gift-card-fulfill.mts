import { getStripe } from "./_lib/stripe.mts";
import { json } from "./_lib/auth.mts";
import { fulfillGiftCardPayment, publicCardView } from "./_lib/giftCards.mts";
import type { Config } from "@netlify/functions";

// Called by the gift card page right after Stripe confirms the payment. We
// never trust the browser: the payment is re-read from Stripe and must be a
// succeeded gift card payment before a card is created. Calling this twice
// for the same payment just returns the same card.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const paymentIntentId = typeof body?.paymentIntentId === "string" ? body.paymentIntentId.trim() : "";
  if (!paymentIntentId.startsWith("pi_")) return json({ error: "Missing payment." }, { status: 400 });

  try {
    const pi = await getStripe().paymentIntents.retrieve(paymentIntentId);
    const { card } = await fulfillGiftCardPayment(pi);
    return json(publicCardView(card));
  } catch (err: any) {
    return json({ error: err?.message || "Could not finish your gift card." }, { status: 400 });
  }
};

export const config: Config = { path: "/api/public/gift-cards/fulfill" };
