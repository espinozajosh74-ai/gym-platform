import { getStore } from "@netlify/blobs";
import { getClientSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const session = getClientSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  // Strong consistency: same reasoning as trainer-me.mts — this powers the
  // dashboard's membership status right after a join/cancel action.
  const store = getStore({ name: "clients", consistency: "strong" });
  const record = await store.get(session.email, { type: "json" });
  if (!record || record.status !== "active") {
    return json({ error: "Not signed in." }, { status: 401 });
  }

  return json({
    name: record.name,
    email: record.email,
    membershipStatus: record.membershipStatus ?? "none",
    memberSince: record.createdAt,
    cancelAtPeriodEnd: record.cancelAtPeriodEnd ?? false,
    currentPeriodEnd: record.currentPeriodEnd ?? null,
    paymentFailed: record.paymentFailed ?? false,
    // Standalone Cold Plunge Membership — separate from the Training
    // Membership fields above, since a client can hold either/both/neither.
    coldPlungeStatus: record.coldPlungeStatus ?? "none",
    coldPlungeCancelAtPeriodEnd: record.coldPlungeCancelAtPeriodEnd ?? false,
    coldPlungeCurrentPeriodEnd: record.coldPlungeCurrentPeriodEnd ?? null,
    // Standalone Contrast Therapy Membership — same independent pattern.
    contrastTherapyStatus: record.contrastTherapyStatus ?? "none",
    contrastTherapyCancelAtPeriodEnd: record.contrastTherapyCancelAtPeriodEnd ?? false,
    contrastTherapyCurrentPeriodEnd: record.contrastTherapyCurrentPeriodEnd ?? null,
    // Standalone Small Group Training Membership — same independent
    // pattern, plus which tier (8 or 12 sessions/mo) they're on.
    smallGroupStatus: record.smallGroupStatus ?? "none",
    smallGroupTier: record.smallGroupTier ?? null,
    smallGroupCustomAmountCents: typeof record.smallGroupCustomAmountCents === "number" ? record.smallGroupCustomAmountCents : null,
    smallGroupCancelAtPeriodEnd: record.smallGroupCancelAtPeriodEnd ?? false,
    smallGroupCurrentPeriodEnd: record.smallGroupCurrentPeriodEnd ?? null,
// Nutrition Coaching add-on ($129/mo), included with Longevity Lab Unlimited.
nutritionStatus: record.nutritionStatus ?? "none",
nutritionCancelAtPeriodEnd: record.nutritionCancelAtPeriodEnd ?? false,
nutritionCurrentPeriodEnd: record.nutritionCurrentPeriodEnd ?? null,
nutritionIncluded: record.smallGroupStatus === "active" && record.smallGroupTier === "unlimited",
// Client intake form status (client-intake.html).
intakeCompletedAt: record.intakeCompletedAt ?? null,
  });
};

export const config: Config = { path: "/api/clients/me" };
