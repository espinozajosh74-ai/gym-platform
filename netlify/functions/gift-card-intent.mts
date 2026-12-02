import { getStripe } from "./_lib/stripe.mts";
import { json } from "./_lib/auth.mts";
import { guardForm } from "./_lib/antispam.mts";
import { logLead } from "./_lib/leads.mts";
import { GIFT_CARD_MIN_CENTS, GIFT_CARD_MAX_CENTS, bonusForAmount, money } from "./_lib/giftCards.mts";
import type { Config } from "@netlify/functions";

// Public, no account needed. Starts a card payment for a gift card. Card only
// (same reasoning as the one-time cold plunge pass: ACH takes days to settle
// and a gift is usually bought right when it's needed). The buyer pays the
// face value exactly: no card surcharge on gifts; our gym absorbs the fee.
// The card itself is created after payment succeeds (see gift-card-fulfill).
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const guard = await guardForm(req, body, { form: "gift-card", contentCheck: { name: body?.buyerName, message: body?.message } });
  if (!guard.ok) return guard.silent ? json({ ok: true }) : json({ error: guard.error }, { status: guard.status });


  // Honeypot: real people never fill this hidden field.
  if (typeof body?.website === "string" && body.website.trim()) return json({ ok: true });

  const str = (v: any, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const amountCents = Number(body?.amountCents);
  const buyerName = str(body?.buyerName, 80);
  const buyerEmail = str(body?.buyerEmail, 120).toLowerCase();
  const recipientName = str(body?.recipientName, 80);
  const recipientEmail = str(body?.recipientEmail, 120).toLowerCase();
  const message = str(body?.message, 300);

  if (!Number.isInteger(amountCents) || amountCents < GIFT_CARD_MIN_CENTS || amountCents > GIFT_CARD_MAX_CENTS) {
    return json({ error: `Gift cards can be ${money(GIFT_CARD_MIN_CENTS)} to ${money(GIFT_CARD_MAX_CENTS)}.` }, { status: 400 });
  }
  if (!buyerName || !buyerEmail || !buyerEmail.includes("@")) {
    return json({ error: "Please enter your name and a valid email." }, { status: 400 });
  }
  if (recipientEmail && !recipientEmail.includes("@")) {
    return json({ error: "The recipient's email doesn't look right." }, { status: 400 });
  }

  const bonusCents = bonusForAmount(amountCents);

  const stripe = getStripe();
  let paymentIntent;
  try {
    paymentIntent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: "usd",
      payment_method_types: ["card"],
      receipt_email: buyerEmail,
      description: `Gift Card — ${money(amountCents)} — ${buyerName}`,
      metadata: {
        kind: "gift_card",
        amountCents: String(amountCents),
        bonusCents: String(bonusCents),
        buyerName,
        buyerEmail,
        recipientName,
        recipientEmail,
        message,
      },
    });
  } catch (err: any) {
    return json({ error: err?.message || "Could not start checkout." }, { status: 402 });
  }

  await logLead({ attr: body?._attr, req,  source: "Gift card buyer", status: "Checkout started", name: buyerName, email: buyerEmail, interest: "Gift card", amount: money(amountCents), details: (recipientName || recipientEmail) ? `For: ${recipientName} ${recipientEmail}`.trim() : "", page: "/gift-cards" });

  return json({ clientSecret: paymentIntent.client_secret, paymentIntentId: paymentIntent.id, bonusCents });
};

export const config: Config = { path: "/api/public/gift-cards/intent" };
