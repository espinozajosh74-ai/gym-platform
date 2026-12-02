import { getStore } from "@netlify/blobs";
import { createHmac } from "node:crypto";
import { getStripe } from "./stripe.mts";
import { env } from "./secrets.mts";

declare const Netlify: any;

// ---- Gift card settings ---------------------------------------------------

export const GIFT_CARD_PRESETS_CENTS = [5000, 10000, 15000, 25000];
export const GIFT_CARD_MIN_CENTS = 2500;
export const GIFT_CARD_MAX_CENTS = 100000;

// Holiday bonus: while the window below is open, gift cards of at least
// minAmountCents get bonusPercent% extra added to the card's balance. The
// bonus is calculated when the buyer starts checkout and stored on the
// payment, so a card is always fulfilled with the bonus it was sold with.
// To change or end the promo, edit these numbers (or set bonusPercent to 0).
export const GIFT_CARD_PROMO = {
  label: "Black Friday Bonus",
  startsAt: Date.parse("2026-11-23T00:00:00-08:00"),
  endsAt: Date.parse("2026-12-01T00:00:00-08:00"),
  bonusPercent: 20,
  minAmountCents: 5000,
};

export function promoActive(now: number = Date.now()): boolean {
  return GIFT_CARD_PROMO.bonusPercent > 0 && now >= GIFT_CARD_PROMO.startsAt && now < GIFT_CARD_PROMO.endsAt;
}

export function bonusForAmount(amountCents: number, now: number = Date.now()): number {
  if (!promoActive(now) || amountCents < GIFT_CARD_PROMO.minAmountCents) return 0;
  return Math.round((amountCents * GIFT_CARD_PROMO.bonusPercent) / 100);
}

// ---- Stores ---------------------------------------------------------------

export function cardsStore() {
  return getStore({ name: "gift-cards", consistency: "strong" });
}
function byPaymentStore() {
  return getStore({ name: "gift-cards-by-payment", consistency: "strong" });
}

// ---- Codes ----------------------------------------------------------------

// No 0/O/1/I so codes are easy to read aloud and type.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// The code is derived from the payment's id with a secret key, so fulfilling
// the same payment twice (e.g. the buyer's browser and the background sync
// racing each other) always produces the same code rather than two cards.
export function codeForPayment(paymentIntentId: string): string {
  const key = env("STRIPE_SECRET_KEY") || "";
  const digest = createHmac("sha256", key).update(`apollo-gift-card:${paymentIntentId}`).digest();
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[digest[i] % 32];
  return `${env("BUSINESS_NAME") || "OUR GYM"}-${s.slice(0, 4)}-${s.slice(4)}`;
}

export function normalizeCode(raw: any): string {
  const s = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.startsWith("" + (env("BUSINESS_NAME") || "OUR GYM") + "") && s.length === 14) return `${env("BUSINESS_NAME") || "OUR GYM"}-${s.slice(6, 10)}-${s.slice(10, 14)}`;
  if (s.length === 8) return `${env("BUSINESS_NAME") || "OUR GYM"}-${s.slice(0, 4)}-${s.slice(4, 8)}`;
  return String(raw || "").trim().toUpperCase();
}

export function money(cents: number): string {
  return "$" + (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
}

// ---- Email (best effort) --------------------------------------------------

async function sendEmail(to: string, subject: string, text: string): Promise<boolean> {
  const apiKey = env("RESEND_API_KEY");
  if (!apiKey || !to) return false;
  const from = env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " <onboarding@resend.dev>";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text, reply_to: (env("SUPPORT_EMAIL") || "") }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function sendGiftCardEmails(card: any): Promise<{ recipientEmailSent: boolean; buyerEmailSent: boolean; staffEmailSent: boolean }> {
  const balance = money(card.balanceCents);
  const bonusLine = card.bonusCents ? ` (${money(card.amountCents)} + ${money(card.bonusCents)} bonus)` : "";
  const how =
    "Use it toward personal training, small group training, cold plunge, and more at " + (env("BUSINESS_NAME") || "our gym") + ".\n" +
    "To redeem, show this code at " + (env("BUSINESS_NAME") || "our gym") + " (" + (env("BUSINESS_ADDRESS") || "our studio") + ") or email .\n" +
    "This gift card does not expire.";

  let recipientEmailSent = false;
  if (card.recipientEmail) {
    recipientEmailSent = await sendEmail(
      card.recipientEmail,
      `${card.buyerName} sent you an ${env("BUSINESS_NAME") || "our gym"} gift card`,
      `Hi ${card.recipientName || "there"},\n\n` +
        `${card.buyerName} sent you an ${env("BUSINESS_NAME") || "our gym"} gift card worth ${balance}${bonusLine}.\n` +
        (card.message ? `\nTheir note: "${card.message}"\n` : "") +
        `\nYour gift card code: ${card.code}\n\n${how}\n\n${env("BUSINESS_NAME") || "our gym"}\n`
    );
  }

  const buyerEmailSent = await sendEmail(
    card.buyerEmail,
    "Your " + (env("BUSINESS_NAME") || "our gym") + " gift card",
    `Hi ${card.buyerName},\n\nThanks for your purchase! Here is your gift card.\n\n` +
      `Code: ${card.code}\nValue: ${balance}${bonusLine}\n` +
      (card.recipientEmail
        ? `Sent to: ${card.recipientName || card.recipientEmail} (${card.recipientEmail})\n`
        : `You can give this code to the recipient yourself.\n`) +
      `\n${how}\n\n${env("BUSINESS_NAME") || "our gym"}\n`
  );

  const staffEmailSent = await sendEmail(
    (env("SUPPORT_EMAIL") || ""),
    `Gift card sold: ${balance} (${card.code})`,
    `Buyer: ${card.buyerName} <${card.buyerEmail}>\n` +
      `Recipient: ${card.recipientName || "-"} <${card.recipientEmail || "none given"}>\n` +
      `Paid: ${money(card.amountCents)}  Bonus: ${money(card.bonusCents || 0)}  Balance: ${balance}\n` +
      `Code: ${card.code}\n` +
      (card.message ? `Message: ${card.message}\n` : "") +
      `\nEmail to recipient sent: ${recipientEmailSent ? "yes" : card.recipientEmail ? "NO - forward the code to them" : "n/a"}\n` +
      `Email to buyer sent: ${buyerEmailSent ? "yes" : "NO - they can see the code on the confirmation screen"}\n` +
      `Manage: ${env("URL") || ""}/admin-gift-cards.html`
  );

  return { recipientEmailSent, buyerEmailSent, staffEmailSent };
}

// ---- Fulfillment ----------------------------------------------------------

// Turns a succeeded gift-card PaymentIntent into a stored card. Safe to call
// any number of times for the same payment: it returns the existing card.
export async function fulfillGiftCardPayment(pi: any): Promise<{ card: any; created: boolean }> {
  if (!pi || pi.status !== "succeeded" || pi.metadata?.kind !== "gift_card") {
    throw new Error("That payment is not a completed gift card purchase.");
  }
  if (pi.amount_refunded && pi.amount_refunded > 0) {
    throw new Error("That payment was refunded.");
  }

  const cards = cardsStore();
  const byPayment = byPaymentStore();

  const existingCode = await byPayment.get(pi.id);
  if (existingCode) {
    const existing = await cards.get(existingCode, { type: "json" });
    if (existing) return { card: existing, created: false };
  }

  const amountCents = Number(pi.metadata.amountCents);
  const bonusCents = Number(pi.metadata.bonusCents || 0);
  const paid = pi.amount_received ?? pi.amount;
  if (!Number.isInteger(amountCents) || amountCents !== paid) {
    throw new Error("Payment amount does not match the gift card amount.");
  }

  const code = codeForPayment(pi.id);
  const sameCode = await cards.get(code, { type: "json" });
  if (sameCode) {
    if (sameCode.paymentIntentId === pi.id) {
      await byPayment.set(pi.id, code);
      return { card: sameCode, created: false };
    }
    throw new Error("Gift card code collision; contact support.");
  }

  const card: any = {
    code,
    paymentIntentId: pi.id,
    status: "active",
    amountCents,
    bonusCents: Number.isInteger(bonusCents) && bonusCents > 0 ? bonusCents : 0,
    balanceCents: amountCents + (Number.isInteger(bonusCents) && bonusCents > 0 ? bonusCents : 0),
    buyerName: pi.metadata.buyerName || "",
    buyerEmail: pi.metadata.buyerEmail || "",
    recipientName: pi.metadata.recipientName || "",
    recipientEmail: pi.metadata.recipientEmail || "",
    message: pi.metadata.message || "",
    createdAt: Date.now(),
    redemptions: [],
  };
  await cards.setJSON(code, card);
  await byPayment.set(pi.id, code);

  const sent = await sendGiftCardEmails(card);
  Object.assign(card, sent);
  await cards.setJSON(code, card);

  return { card, created: true };
}

// Finds gift-card payments in Stripe that succeeded but never became cards
// (for example the buyer closed the tab right after paying) and fulfills them.
export async function reconcileGiftCardPayments(sinceDays: number = 14, minAgeMs: number = 0): Promise<{ checked: number; created: number; errors: string[] }> {
  const stripe: any = getStripe();
  const since = Math.floor((Date.now() - sinceDays * 86400000) / 1000);
  let checked = 0;
  let created = 0;
  const errors: string[] = [];
  let page: string | undefined;
  do {
    const res: any = await stripe.paymentIntents.search({
      query: `status:'succeeded' AND metadata['kind']:'gift_card' AND created>${since}`,
      limit: 100,
      ...(page ? { page } : {}),
    });
    for (const pi of res.data) {
      checked++;
      if (Date.now() - pi.created * 1000 < minAgeMs) continue;
      try {
        const r = await fulfillGiftCardPayment(pi);
        if (r.created) created++;
      } catch (e: any) {
        errors.push(`${pi.id}: ${e?.message || "failed"}`);
      }
    }
    page = res.has_more ? res.next_page : undefined;
  } while (page);
  return { checked, created, errors };
}

export function publicCardView(card: any) {
  return {
    code: card.code,
    amountCents: card.amountCents,
    bonusCents: card.bonusCents || 0,
    balanceCents: card.balanceCents,
    recipientName: card.recipientName || "",
    recipientEmail: card.recipientEmail || "",
    recipientEmailSent: !!card.recipientEmailSent,
    buyerEmailSent: !!card.buyerEmailSent,
  };
}
