import { json } from "./_lib/auth.mts";
import { GIFT_CARD_PRESETS_CENTS, GIFT_CARD_MIN_CENTS, GIFT_CARD_MAX_CENTS, GIFT_CARD_PROMO, promoActive } from "./_lib/giftCards.mts";
import type { Config } from "@netlify/functions";

// Public: what the gift card page needs to draw itself (amount choices and
// whether a holiday bonus is running right now).
export default async (req: Request) => {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  return json({
    presetsCents: GIFT_CARD_PRESETS_CENTS,
    minCents: GIFT_CARD_MIN_CENTS,
    maxCents: GIFT_CARD_MAX_CENTS,
    promo: promoActive()
      ? {
          label: GIFT_CARD_PROMO.label,
          bonusPercent: GIFT_CARD_PROMO.bonusPercent,
          minAmountCents: GIFT_CARD_PROMO.minAmountCents,
          endsAt: GIFT_CARD_PROMO.endsAt,
        }
      : null,
  });
};

export const config: Config = { path: "/api/public/gift-cards/config" };
