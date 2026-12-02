import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { cardsStore, normalizeCode, reconcileGiftCardPayments } from "./_lib/giftCards.mts";
import type { Config } from "@netlify/functions";

// Admin only. GET lists every gift card. POST does one of:
//   { action: "redeem", code, amountCents, note }  take value off a card
//   { action: "void", code }                       cancel a card (e.g. refunded)
//   { action: "reconcile" }                        pull in any paid-but-missing cards from Stripe
export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = cardsStore();

  if (req.method === "GET") {
    const { blobs } = await store.list();
    const cards = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as any[];
    cards.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    const outstandingCents = cards.filter((c) => c.status === "active").reduce((sum, c) => sum + (c.balanceCents || 0), 0);
    return json({ cards, outstandingCents });
  }

  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  if (body?.action === "reconcile") {
    try {
      const result = await reconcileGiftCardPayments(90, 0);
      return json(result);
    } catch (err: any) {
      return json({ error: err?.message || "Could not sync with Stripe." }, { status: 500 });
    }
  }

  const code = normalizeCode(body?.code);
  const card: any = await store.get(code, { type: "json" });
  if (!card) return json({ error: "No gift card found with that code." }, { status: 404 });

  if (body?.action === "void") {
    card.status = "void";
    card.voidedAt = Date.now();
    card.voidedBy = session.email;
    await store.setJSON(code, card);
    return json({ card });
  }

  if (body?.action === "redeem") {
    const amountCents = Number(body?.amountCents);
    if (card.status !== "active") return json({ error: "That gift card is not active." }, { status: 400 });
    if (!Number.isInteger(amountCents) || amountCents <= 0) return json({ error: "Enter an amount to redeem." }, { status: 400 });
    if (amountCents > card.balanceCents) {
      return json({ error: `Only $${(card.balanceCents / 100).toFixed(2)} left on that card.` }, { status: 400 });
    }
    card.balanceCents -= amountCents;
    card.redemptions = card.redemptions || [];
    card.redemptions.push({
      at: Date.now(),
      amountCents,
      note: typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "",
      by: session.email,
    });
    await store.setJSON(code, card);
    return json({ card });
  }

  return json({ error: "Unknown action." }, { status: 400 });
};

export const config: Config = { path: "/api/admin/gift-cards" };
