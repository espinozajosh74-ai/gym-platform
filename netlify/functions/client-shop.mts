import { getClientSessionFromRequest, json } from "./_lib/auth.mts";
import { tstore, getConfig, dollars } from "./_lib/tenant.mts";
import { getCredits, adjustCredits } from "./_lib/credits.mts";
import { getStripe, amountWithCardSurcharge } from "./_lib/stripe.mts";
import { getPromo, evaluatePromo, redeemPromo } from "./_lib/promos.mts";
import { sendEmail } from "./_lib/mailer.mts";
import type { Config } from "@netlify/functions";

// Client app "Shop" tab. GET lists items; POST /buy charges the card on file for a credit pack.
// Link items (memberships, gift cards, ...) just open their existing checkout page.
export default async (req: Request) => {
  const s = getClientSessionFromRequest(req);
  if (!s?.email) return json({ error: "Not signed in." }, { status: 401 });
  const client: any = await tstore("clients").get(s.email, { type: "json" });
  if (!client || client.status !== "active") return json({ error: "Not signed in." }, { status: 401 });
  const cfg = await getConfig();
  const items = cfg.shop.items.filter((i) => i.active);

  if (req.method === "GET") {
    return json({ business: cfg.business.name, credits: await getCredits(client.email), hasCard: !!(client.stripeCustomerId && client.stripePaymentMethodId), cardFeeNote: client.paymentMethodType === "card" ? "Card payments include a small processing fee." : "", items });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let b: any; try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const item = items.find((i) => i.id === String(b.itemId));
  if (!item || item.kind !== "credits" || !item.credits) return json({ error: "That item isn't available." }, { status: 400 });
  if (!client.stripeCustomerId || !client.stripePaymentMethodId) return json({ error: "Add a payment method first.", needsCard: true }, { status: 400 });

  const subtotal = item.priceCents || 0;
  let discount = 0, code: string | null = null;
  if (b.promoCode) {
    const r = evaluatePromo(await getPromo(b.promoCode), subtotal, { email: client.email, scope: "pos" });
    if (!r.ok) return json({ error: (r as any).error || "That code can't be used." }, { status: 400 });
    discount = r.discountCents; code = String(b.promoCode).toUpperCase();
  }
  const base = Math.max(0, subtotal - discount);
  const charge = amountWithCardSurcharge(base, client.paymentMethodType);
  const id = "app_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let paymentIntentId: string | null = null;
  if (charge > 0) {
    try {
      const pi = await getStripe().paymentIntents.create({
        amount: charge, currency: "usd", customer: client.stripeCustomerId, payment_method: client.stripePaymentMethodId,
        payment_method_types: [client.paymentMethodType === "us_bank_account" ? "us_bank_account" : "card"], off_session: true, confirm: true,
        description: `${cfg.business.name}: ${item.title}`, metadata: { kind: "app_shop", saleId: id, clientEmail: client.email, itemId: item.id },
      });
      if (pi.status !== "succeeded" && pi.status !== "processing") return json({ error: "Your payment method needs attention. Nothing was charged." }, { status: 402 });
      paymentIntentId = pi.id;
    } catch (e: any) { return json({ error: e?.message || "Payment failed. Nothing was charged." }, { status: 402 }); }
  }
  await adjustCredits(client.email, item.credits, `Purchased: ${item.title}`, id, "app");
  if (code) await redeemPromo(code, client.email);
  await tstore("pos-sales").setJSON(id, { id, at: Date.now(), status: "paid", staff: "app", clientEmail: client.email, clientName: client.name || null, lines: [{ name: item.title, qty: 1, unitCents: subtotal, productId: "credits:" + item.credits }], subtotalCents: subtotal, discountCents: discount, promoCode: code, totalCents: charge, method: "card", paymentIntentId, source: "app" });
  sendEmail({ to: client.email, transactional: true, kind: "receipt", subject: `Receipt from ${cfg.business.name}`, text: `Thanks for your purchase!\n\n${item.title}: ${dollars(charge)}\n${item.credits} credit(s) added to your account.\n\n${cfg.business.name}` }).catch(() => {});
  return json({ ok: true, credits: await getCredits(client.email), charged: charge });
};
export const config: Config = { path: ["/api/clients/shop", "/api/clients/shop/buy"] };
