import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { getConfig, saveConfig, tstore } from "./_lib/tenant.mts";
import { getPromo, evaluatePromo, redeemPromo } from "./_lib/promos.mts";
import { getStripe, amountWithCardSurcharge } from "./_lib/stripe.mts";
import { adjustCredits } from "./_lib/credits.mts";
import { sendEmail } from "./_lib/mailer.mts";
import { dollars } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

// Point of sale for the front desk: sell retail and add-ons, drop-ins, gift
// certificates and session credits. Pay with the client's saved card, cash/other
// (recorded), or put it on their credit balance. Refunds need the pos.refund permission.

type Line = { name: string; qty: number; unitCents: number; productId?: string };

export function priceCart(lines: Line[], taxPercent: number, discountCents = 0) {
  const subtotal = lines.reduce((s, l) => s + l.qty * l.unitCents, 0);
  const afterDiscount = Math.max(0, subtotal - discountCents);
  const tax = Math.round(afterDiscount * taxPercent / 100);
  return { subtotal, discount: Math.min(discountCents, subtotal), tax, total: afterDiscount + tax };
}

export default async (req: Request) => {
  const cfg = await getConfig();
  const sales = tstore("pos-sales");
  const url = new URL(req.url);
  const sub = url.pathname.split("/").pop();

  if (req.method === "GET") {
    const a = await requireAccess(req, "pos");
    if (a instanceof Response) return a;
    if (sub === "catalog") return json({ products: cfg.pos.products.filter((p) => p.active), taxPercent: cfg.pos.taxPercent, services: cfg.booking.services.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, priceCents: s.priceCents })) });
    const { blobs } = await sales.list();
    const rows = (await Promise.all(blobs.slice(0, 300).map((b) => sales.get(b.key, { type: "json" })))).filter(Boolean) as any[];
    const day = url.searchParams.get("day");
    const filtered = day ? rows.filter((r) => new Date(r.at).toLocaleDateString("en-CA", { timeZone: cfg.business.timezone }) === day) : rows;
    return json({ sales: filtered, totals: { count: filtered.filter((r) => r.status === "paid").length, cents: filtered.filter((r) => r.status === "paid").reduce((s, r) => s + r.totalCents, 0) } });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (sub === "catalog") {
    const a = await requireAccess(req, "settings");
    if (a instanceof Response) return a;
    const products = (Array.isArray(body.products) ? body.products : []).slice(0, 200).map((p: any, i: number) => ({ id: String(p.id || "p" + Date.now().toString(36) + i), name: String(p.name || "").slice(0, 80), priceCents: Math.max(0, Math.round(Number(p.priceCents) || 0)), active: p.active !== false })).filter((p: any) => p.name);
    const next = await saveConfig({ pos: { products, taxPercent: Math.max(0, Math.min(30, Number(body.taxPercent) || 0)) } });
    return json({ ok: true, pos: next.pos });
  }

  if (sub === "refund") {
    const a = await requireAccess(req, "pos.refund");
    if (a instanceof Response) return a;
    const sale: any = await sales.get(String(body.saleId || ""), { type: "json" });
    if (!sale || sale.status !== "paid") return json({ error: "Sale not found or already refunded." }, { status: 404 });
    if (sale.method === "card" && sale.paymentIntentId) { try { await (getStripe() as any).refunds.create({ payment_intent: sale.paymentIntentId }); } catch (e: any) { return json({ error: e?.message || "Refund failed." }, { status: 502 }); } }
    if (sale.method === "credits" && sale.clientEmail) await adjustCredits(sale.clientEmail, sale.creditsSpent || 0, "POS refund", sale.id, a.email);
    sale.status = "refunded"; sale.refundedAt = Date.now(); sale.refundedBy = a.email;
    await sales.setJSON(sale.id, sale);
    return json({ ok: true, sale });
  }

  // sale (sub === "sale")
  const a = await requireAccess(req, "pos");
  if (a instanceof Response) return a;
  const lines: Line[] = (Array.isArray(body.lines) ? body.lines : []).slice(0, 50).map((l: any) => ({ name: String(l.name || "").slice(0, 80), qty: Math.max(1, Math.min(99, Math.round(Number(l.qty) || 1))), unitCents: Math.max(0, Math.round(Number(l.unitCents) || 0)), productId: l.productId })).filter((l: Line) => l.name);
  if (!lines.length) return json({ error: "Add something to the cart." }, { status: 400 });
  const clientEmail = String(body.clientEmail || "").trim().toLowerCase() || null;
  const client: any = clientEmail ? await tstore("clients").get(clientEmail, { type: "json" }) : null;
  let promoDiscount = 0, promoCode: string | null = null;
  const subtotal = lines.reduce((s, l) => s + l.qty * l.unitCents, 0);
  if (body.promoCode) {
    const r = evaluatePromo(await getPromo(body.promoCode), subtotal, { email: clientEmail || undefined, scope: "pos" });
    if (!r.ok) return json({ error: r.error }, { status: 400 });
    promoDiscount = r.discountCents; promoCode = String(body.promoCode).toUpperCase();
  }
  const price = priceCart(lines, cfg.pos.taxPercent, promoDiscount);
  const method = ["card", "cash", "other", "credits", "comp"].includes(body.method) ? body.method : "cash";
  const id = "pos_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let paymentIntentId: string | null = null, chargedCents = price.total, creditsSpent = 0;

  if (method === "card") {
    if (!client?.stripeCustomerId || !client?.stripePaymentMethodId) return json({ error: "That client has no card on file. Take cash/other, or have them add a card in the portal." }, { status: 400 });
    chargedCents = amountWithCardSurcharge(price.total, client.paymentMethodType);
    try {
      const pi = await getStripe().paymentIntents.create({
        amount: chargedCents, currency: "usd", customer: client.stripeCustomerId, payment_method: client.stripePaymentMethodId,
        payment_method_types: [client.paymentMethodType === "us_bank_account" ? "us_bank_account" : "card"], off_session: true, confirm: true,
        description: `POS sale — ${lines.map((l) => l.name).join(", ").slice(0, 120)}`, metadata: { kind: "pos_sale", saleId: id, clientEmail: client.email, staff: a.email },
      });
      if (pi.status !== "succeeded" && pi.status !== "processing") return json({ error: "The card needs attention (not charged)." }, { status: 402 });
      paymentIntentId = pi.id;
    } catch (e: any) { return json({ error: e?.message || "Card declined (not charged)." }, { status: 402 }); }
  } else if (method === "credits") {
    if (!clientEmail) return json({ error: "Pick a client to use credits." }, { status: 400 });
    creditsSpent = Math.max(1, Math.round(Number(body.credits) || 1));
    const r = await adjustCredits(clientEmail, -creditsSpent, "POS sale", id, a.email);
    if (!r.ok) return json({ error: r.error || "Not enough credits." }, { status: 400 });
    chargedCents = 0;
  } else if (method === "comp") chargedCents = 0;

  const sale = { id, at: Date.now(), status: "paid", staff: a.email, clientEmail, clientName: client?.name || String(body.clientName || "") || null, lines, subtotalCents: price.subtotal, discountCents: price.discount, promoCode, taxCents: price.tax, totalCents: price.total, chargedCents, method, paymentIntentId, creditsSpent, note: String(body.note || "").slice(0, 200) };
  await sales.setJSON(id, sale);
  if (promoCode) await redeemPromo(promoCode, clientEmail || undefined);
  // Selling session credits: lines flagged with credits add to the balance.
  const creditLines = lines.filter((l) => (l as any).productId && String((l as any).productId).startsWith("credits:"));
  if (clientEmail && creditLines.length) for (const l of creditLines) await adjustCredits(clientEmail, Number(String(l.productId).split(":")[1]) * l.qty, `Purchased: ${l.name}`, id, a.email);
  if (clientEmail && method !== "comp") sendEmail({ to: clientEmail, transactional: true, kind: "receipt", subject: `Receipt from ${cfg.business.name}`, text: `Thanks for your purchase!\n\n${lines.map((l) => `${l.qty} x ${l.name} — ${dollars(l.qty * l.unitCents)}`).join("\n")}\n${price.discount ? `Discount: -${dollars(price.discount)}\n` : ""}${price.tax ? `Tax: ${dollars(price.tax)}\n` : ""}Total: ${dollars(price.total)}${chargedCents !== price.total && method === "card" ? ` (card total with 1.5% fee: ${dollars(chargedCents)})` : ""}\nPaid by: ${method}\n\n${cfg.business.name}` }).catch(() => {});
  return json({ ok: true, sale });
};
export const config: Config = { path: ["/api/admin/pos/sale", "/api/admin/pos/sales", "/api/admin/pos/catalog", "/api/admin/pos/refund"] };
