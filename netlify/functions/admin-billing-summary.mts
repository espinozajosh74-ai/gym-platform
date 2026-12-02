import { getStore } from "@netlify/blobs";
import { getStripe, VOUCHER_PACKAGES, MEMBERSHIP_PLANS, COLD_PLUNGE_PLAN, CONTRAST_THERAPY_PLAN, SMALL_GROUP_PLANS, NUTRITION_PLAN } from "./_lib/stripe.mts";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Powers the admin Billing page's KPI dashboard. Unlike admin-billing-transactions.mts
// (which just mirrors Stripe's most recent 25 charges), this endpoint aggregates —
// revenue by period, by product line, live MRR, session-delivery counts, and a
// handful of rule-based "here's what to do about it" recommendations.
//
// CLASSIFYING A CHARGE: every PaymentIntent WE create directly (voucher
// purchases, auto-repurchases, overage/late-cancel session billing, the Cold
// Plunge one-time pass) carries a metadata.kind we set ourselves, so those
// are classified exactly. Subscription-driven charges (Training Membership,
// Unlimited Membership, Cold Plunge/Contrast Therapy/Small Group
// Memberships) are different: Stripe does NOT copy the `metadata` passed to
// `subscriptions.create()` onto the invoice's PaymentIntent, so every
// renewal charge — and even the very first one — shows up with empty
// metadata. There's no clean fix short of adding `payment_intent_data.metadata`
// to invoice settings (a Stripe config change, not something fixable by
// reading transactions after the fact), so instead we classify those by
// matching the exact charge amount against the known plan prices (ACH and
// card-surcharge variants both computed from the same constants
// _lib/stripe.mts uses to charge them, so this can't drift out of sync with
// actual pricing).
const KIND_CATEGORY: Record<string, { category: string; label: string }> = {
  voucher_purchase: { category: "voucher_package", label: "Voucher Packages" },
  voucher_auto_repurchase: { category: "voucher_package", label: "Voucher Packages (Auto-Repurchase)" },
  overage_session: { category: "pay_as_you_go", label: "Pay-As-You-Go Sessions" },
  late_cancel_session: { category: "pay_as_you_go", label: "Late-Cancellation Fees" },
  cold_plunge_onetime: { category: "cold_plunge_onetime", label: "Cold Plunge — One-Time Passes" },
};

function buildAmountLookup(customSmallGroupAmountsCents: number[] = []): Record<number, { category: string; label: string }> {
  const table: Record<number, { category: string; label: string }> = {};
  const addBoth = (baseCents: number, category: string, label: string) => {
    table[baseCents] = { category, label };
    table[Math.round(baseCents * 1.015)] = { category, label }; // card surcharge variant
  };
  addBoth(MEMBERSHIP_PLANS.training.amountCents, "training_membership", "Personal Training Memberships (Client)");
  addBoth(MEMBERSHIP_PLANS.unlimited.amountCents, "unlimited_membership", "Unlimited Trainer Memberships");
  addBoth(COLD_PLUNGE_PLAN.amountCents, "cold_plunge_membership", "Cold Plunge Memberships");
  addBoth(CONTRAST_THERAPY_PLAN.amountCents, "contrast_therapy_membership", "Contrast Therapy Memberships");
  addBoth(SMALL_GROUP_PLANS["8"].amountCents, "small_group_membership", "Small Group Training Memberships");
  addBoth(SMALL_GROUP_PLANS["12"].amountCents, "small_group_membership", "Small Group Training Memberships");
  addBoth(SMALL_GROUP_PLANS["2x"].amountCents, "small_group_membership", "Small Group Training Memberships");
  addBoth(SMALL_GROUP_PLANS["3x"].amountCents, "small_group_membership", "Small Group Training Memberships");
  addBoth(SMALL_GROUP_PLANS["unlimited"].amountCents, "small_group_membership", "Small Group Training Memberships");
  addBoth(NUTRITION_PLAN.amountCents, "nutrition_coaching", "Nutrition Coaching");
for (const amt of customSmallGroupAmountsCents) {
addBoth(amt, "small_group_membership", "Small Group Training Memberships");
}
  return table;
}

function classify(pi: any, amountLookup: Record<number, { category: string; label: string }>) {
  const kind = pi.metadata?.kind;
  if (kind && KIND_CATEGORY[kind]) return { ...KIND_CATEGORY[kind], kind };
  const match = amountLookup[pi.amount];
  if (match) return { ...match, kind: match.category };
  return { category: "other", label: "Other", kind: kind || "other" };
}

function dayKey(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function fmt(cents: number): string {
  return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const stripe = getStripe();
  // --- Live account state (trainers/clients stores) — fetched up front so
// any grandfathered/custom Small Group prices can feed the amount lookup
// used to classify Stripe charges below. ---
const trainerStore = getStore({ name: "trainers", consistency: "strong" });
const { blobs: trainerBlobs } = await trainerStore.list();
const trainers = (
  await Promise.all(trainerBlobs.map((b) => trainerStore.get(b.key, { type: "json" })))
).filter(Boolean) as any[];

const clientStore = getStore({ name: "clients", consistency: "strong" });
const { blobs: clientBlobs } = await clientStore.list();
const clients = (
  await Promise.all(clientBlobs.map((b) => clientStore.get(b.key, { type: "json" })))
).filter(Boolean) as any[];

const activeTrainers = trainers.filter((t) => t.status === "active");
const activeClients = clients.filter((c) => c.status === "active");

const customSmallGroupAmountsCents = Array.from(
  new Set(
    activeClients
      .filter((c) => c.smallGroupStatus === "active" && typeof c.smallGroupCustomAmountCents === "number")
      .map((c) => c.smallGroupCustomAmountCents as number)
  )
);
const amountLookup = buildAmountLookup(customSmallGroupAmountsCents);

  const now = Date.now();
  const todayStart = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime();
  const monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const prevMonthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth() - 1, 1).getTime();
  const daysIntoMonth = Math.floor((now - monthStart) / (24 * 60 * 60 * 1000)) + 1;
  const prevMonthSameDayCutoff = prevMonthStart + daysIntoMonth * 24 * 60 * 60 * 1000;
  const last7Start = now - 7 * 24 * 60 * 60 * 1000;
  const last30Start = now - 30 * 24 * 60 * 60 * 1000;
  const prev30Start = now - 60 * 24 * 60 * 60 * 1000;
  const ninetyDaysAgoSec = Math.floor((now - 90 * 24 * 60 * 60 * 1000) / 1000);

  // Daily buckets for the last 30 days, pre-seeded in order so the trend
  // chart always has a full 30-day axis even on days with $0 revenue.
  const dailyMap: Record<string, number> = {};
  for (let i = 29; i >= 0; i--) {
    dailyMap[dayKey(now - i * 24 * 60 * 60 * 1000)] = 0;
  }

  let revenueToday = 0;
  let revenueLast7 = 0;
  let revenueMonthToDate = 0;
  let revenuePrevMonthSameDay = 0;
  let revenuePrevMonthTotal = 0;
  let revenueLast30 = 0;
  let revenuePrev30 = 0;
  let failedAttemptsThisMonth = 0;
  let failedAttemptsAmountThisMonth = 0;

  const categoryTotalsThisMonth: Record<string, { label: string; amountCents: number; count: number }> = {};
  // trainerEmail -> cents spent this month on voucher/overage/late-cancel
  // charges (the only categories that carry trainerEmail in metadata) — used
  // below to spot Unlimited-Membership upsell candidates and trainers
  // leaning on pricier pay-as-you-go billing.
  const trainerSpendThisMonth: Record<string, { total: number; payAsYouGo: number }> = {};

  let pageCount = 0;
  for await (const pi of stripe.paymentIntents.list({ created: { gte: ninetyDaysAgoSec }, limit: 100 })) {
    pageCount++;
    if (pageCount > 2000) break; // safety cap — a small gym won't come close to this in 90 days

    const createdMs = pi.created * 1000;

    if (pi.status !== "succeeded") {
      if (createdMs >= monthStart) {
        failedAttemptsThisMonth++;
        failedAttemptsAmountThisMonth += pi.amount;
      }
      continue;
    }

    if (createdMs >= todayStart) revenueToday += pi.amount;
    if (createdMs >= last7Start) revenueLast7 += pi.amount;
    if (createdMs >= monthStart) revenueMonthToDate += pi.amount;
    if (createdMs >= prevMonthStart && createdMs < prevMonthSameDayCutoff) revenuePrevMonthSameDay += pi.amount;
    if (createdMs >= prevMonthStart && createdMs < monthStart) revenuePrevMonthTotal += pi.amount;
    if (createdMs >= last30Start) revenueLast30 += pi.amount;
    if (createdMs >= prev30Start && createdMs < last30Start) revenuePrev30 += pi.amount;

    if (createdMs >= now - 30 * 24 * 60 * 60 * 1000) {
      const key = dayKey(createdMs);
      if (key in dailyMap) dailyMap[key] += pi.amount;
    }

    if (createdMs >= monthStart) {
      const { category, label } = classify(pi, amountLookup);
      if (!categoryTotalsThisMonth[category]) categoryTotalsThisMonth[category] = { label, amountCents: 0, count: 0 };
      categoryTotalsThisMonth[category].amountCents += pi.amount;
      categoryTotalsThisMonth[category].count += 1;

      const trainerEmail = pi.metadata?.trainerEmail;
      if (trainerEmail && (category === "voucher_package" || category === "pay_as_you_go")) {
        if (!trainerSpendThisMonth[trainerEmail]) trainerSpendThisMonth[trainerEmail] = { total: 0, payAsYouGo: 0 };
        trainerSpendThisMonth[trainerEmail].total += pi.amount;
        if (category === "pay_as_you_go") trainerSpendThisMonth[trainerEmail].payAsYouGo += pi.amount;
      }
    }
  }

    const unlimitedTrainers = activeTrainers.filter((t) => t.membershipStatus === "active");
  const trainingClients = activeClients.filter((c) => c.membershipStatus === "active");
  const coldPlungeClients = activeClients.filter((c) => c.coldPlungeStatus === "active");
  const contrastTherapyClients = activeClients.filter((c) => c.contrastTherapyStatus === "active");
  const smallGroupActiveClients = activeClients.filter((c) => c.smallGroupStatus === "active");

  // MRR uses each client's actual charged amount when they have a
  // grandfathered/custom price (smallGroupCustomAmountCents), falling back
  // to the standard tier price otherwise.
  const smallGroupMrrCentsComputed = smallGroupActiveClients.reduce((sum, c) => {
    if (typeof c.smallGroupCustomAmountCents === "number") return sum + c.smallGroupCustomAmountCents;
    const plan = SMALL_GROUP_PLANS[c.smallGroupTier as string];
    return sum + (plan ? plan.amountCents : 0);
  }, 0);

  const mrr = {
    unlimitedTrainerCount: unlimitedTrainers.length,
    unlimitedTrainerMrrCents: unlimitedTrainers.length * MEMBERSHIP_PLANS.unlimited.amountCents,
    trainingClientCount: trainingClients.length,
    trainingClientMrrCents: trainingClients.length * MEMBERSHIP_PLANS.training.amountCents,
    coldPlungeClientCount: coldPlungeClients.length,
    coldPlungeMrrCents: coldPlungeClients.length * COLD_PLUNGE_PLAN.amountCents,
    contrastTherapyClientCount: contrastTherapyClients.length,
    contrastTherapyMrrCents: contrastTherapyClients.length * CONTRAST_THERAPY_PLAN.amountCents,
  smallGroupClientCount: smallGroupActiveClients.length,
  smallGroupMrrCents: smallGroupMrrCentsComputed,
    totalMrrCents: 0,
  };
  mrr.totalMrrCents =
    mrr.unlimitedTrainerMrrCents +
    mrr.trainingClientMrrCents +
    mrr.coldPlungeMrrCents +
    mrr.contrastTherapyMrrCents +
    mrr.smallGroupMrrCents;

  const outstandingVoucherSessions = activeTrainers.reduce((sum, t) => sum + (t.voucherBalance ?? 0), 0);

  const paymentFailedAccounts =
    trainers.filter((t) => t.paymentFailed).length + clients.filter((c) => c.paymentFailed).length;

  const cancelingAtPeriodEnd =
    trainers.filter((t) => t.cancelAtPeriodEnd).length +
    clients.filter((c) => c.cancelAtPeriodEnd).length +
    clients.filter((c) => c.coldPlungeCancelAtPeriodEnd).length +
    clients.filter((c) => c.contrastTherapyCancelAtPeriodEnd).length +
    clients.filter((c) => c.smallGroupCancelAtPeriodEnd).length;

  // Trainers exposed to overage billing right now: balance empty, no
  // auto-repurchase configured, and not covered by Unlimited.
  const exposedTrainers = activeTrainers.filter(
    (t) => (t.voucherBalance ?? 0) <= 0 && !t.autoRepurchasePackage && t.membershipStatus !== "active"
  );

  // --- Sessions delivered this month (operational view — distinct from $,
  // since a voucher-covered or membership-covered session is $0 in Stripe) ---
  const sessionsStore = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const { blobs: sessionBlobs } = await sessionsStore.list();
  const allSessions = (
    await Promise.all(sessionBlobs.map((b) => sessionsStore.get(b.key, { type: "json" })))
  ).filter(Boolean) as any[];

  const sessionsThisMonth = allSessions.filter((s) => s.startTime >= monthStart && s.startTime <= now);
  const sessionStats = {
    total: sessionsThisMonth.length,
    voucherCovered: sessionsThisMonth.filter((s) => s.billingType === "voucher").length,
    membershipCovered: sessionsThisMonth.filter((s) => s.billingType === "membership").length,
    overage: sessionsThisMonth.filter((s) => s.billingType === "overage").length,
    autoRepurchase: sessionsThisMonth.filter((s) => s.billingType === "auto_repurchase").length,
    noShow: sessionsThisMonth.filter((s) => s.status === "no_show").length,
    canceledNoCharge: sessionsThisMonth.filter((s) => s.status === "canceled" && !s.lateCancel).length,
    lateCancelBilled: sessionsThisMonth.filter((s) => s.status === "canceled" && s.lateCancel && !s.lateCancelPending).length,
    paymentFailed: sessionsThisMonth.filter((s) => s.status === "payment_failed").length,
  };

  // --- Recommendations: rule-based, grounded in the numbers above, capped
  // to the most actionable few so this doesn't turn into a wall of text ---
  const trainerNameByEmail: Record<string, string> = {};
  for (const t of trainers) trainerNameByEmail[t.email] = t.name || t.email;

  const recommendations: { title: string; detail: string }[] = [];

  // 1) Trainers whose pay-as-you-go + voucher spend this month already beats
  // the flat Unlimited Membership price — they'd be better off (and our gym
  // would have guaranteed recurring revenue instead of lumpy per-session fees).
  const unlimitedPrice = MEMBERSHIP_PLANS.unlimited.amountCents;
  const upsellCandidates = Object.entries(trainerSpendThisMonth)
    .filter(([email, spend]) => spend.total >= unlimitedPrice && !unlimitedTrainers.some((t) => t.email === email))
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 3);
  if (upsellCandidates.length) {
    const names = upsellCandidates.map(([email, spend]) => `${trainerNameByEmail[email] || email} (${fmt(spend.total)})`).join(", ");
    recommendations.push({
      title: `Pitch Unlimited Membership to ${upsellCandidates.length} trainer${upsellCandidates.length > 1 ? "s" : ""}`,
      detail: `${names} already spent more than the $1,100/mo Unlimited price on sessions this month. Moving them to Unlimited locks in guaranteed recurring revenue instead of lumpy per-session billing.`,
    });
  }

  // 2) Trainers leaning on pay-as-you-go pricing instead of a discounted
  // package — flag anyone with 2+ overage/late-cancel charges this month.
  const overageHeavy = Object.entries(trainerSpendThisMonth)
    .filter(([, spend]) => spend.payAsYouGo > 0)
    .sort((a, b) => b[1].payAsYouGo - a[1].payAsYouGo)
    .slice(0, 3);
  if (overageHeavy.length) {
    const totalOverage = overageHeavy.reduce((sum, [, s]) => sum + s.payAsYouGo, 0);
    const names = overageHeavy.map(([email]) => trainerNameByEmail[email] || email).join(", ");
    recommendations.push({
      title: `Move ${overageHeavy.length} trainer${overageHeavy.length > 1 ? "s" : ""} off pay-as-you-go pricing`,
      detail: `${names} paid ${fmt(totalOverage)} combined in overage/late-cancel fees this month at the $30/session rate. A 12-Session Package drops that to $27/session, or turning on auto-repurchase (Vouchers page) does it automatically going forward.`,
    });
  }

  // 3) Trainers currently exposed: 0 balance, no auto-repurchase, no Unlimited.
  if (exposedTrainers.length) {
    recommendations.push({
      title: `${exposedTrainers.length} trainer${exposedTrainers.length > 1 ? "s are" : " is"} one session away from full-price overage billing`,
      detail: `Balance is at 0, auto-repurchase is off, and they're not on Unlimited. Their next session bills at the $30 (or $30.45 card) overage rate instead of a package rate. Worth a nudge to turn on auto-repurchase.`,
    });
  }

  // 4) Payment failures — real revenue at risk, not just a UX nag.
  if (paymentFailedAccounts > 0) {
    recommendations.push({
      title: `${paymentFailedAccounts} account${paymentFailedAccounts > 1 ? "s have" : " has"} a failed payment`,
      detail: `These accounts need an updated payment method before their next renewal or session bill goes through. ${failedAttemptsThisMonth > 0 ? `${failedAttemptsThisMonth} charge attempt${failedAttemptsThisMonth > 1 ? "s" : ""} failed this month (${fmt(failedAttemptsAmountThisMonth)} uncollected).` : ""}`,
    });
  }

  // 5) Memberships about to lapse.
  if (cancelingAtPeriodEnd > 0) {
    recommendations.push({
      title: `${cancelingAtPeriodEnd} membership${cancelingAtPeriodEnd > 1 ? "s are" : " is"} set to cancel at period end`,
      detail: `These won't renew unless someone reaches out. Catching them before the period ends is the cheapest way to protect ${fmt(mrr.totalMrrCents)}/mo in current MRR.`,
    });
  }

  // 6) Trend context — always include so the dashboard isn't just a punch list.
  const paceVsLastMonth = revenuePrevMonthSameDay > 0
    ? Math.round(((revenueMonthToDate - revenuePrevMonthSameDay) / revenuePrevMonthSameDay) * 100)
    : null;
  if (paceVsLastMonth !== null) {
    recommendations.push({
      title: paceVsLastMonth >= 0
        ? `Revenue is pacing ${paceVsLastMonth}% ahead of last month`
        : `Revenue is pacing ${Math.abs(paceVsLastMonth)}% behind last month`,
      detail: `${fmt(revenueMonthToDate)} collected in the first ${daysIntoMonth} day${daysIntoMonth > 1 ? "s" : ""} of this month vs. ${fmt(revenuePrevMonthSameDay)} through the same point last month (last month's full total: ${fmt(revenuePrevMonthTotal)}).`,
    });
  }

  return json({
    revenue: {
      today: revenueToday,
      last7Days: revenueLast7,
      monthToDate: revenueMonthToDate,
      prevMonthSameDay: revenuePrevMonthSameDay,
      prevMonthTotal: revenuePrevMonthTotal,
      last30Days: revenueLast30,
      prev30Days: revenuePrev30,
      daysIntoMonth,
      daily: Object.entries(dailyMap).map(([date, amountCents]) => ({ date, amountCents })),
    },
    categoriesThisMonth: Object.entries(categoryTotalsThisMonth)
      .map(([category, v]) => ({ category, ...v }))
      .sort((a, b) => b.amountCents - a.amountCents),
    mrr,
    operations: {
      activeTrainers: activeTrainers.length,
      activeClients: activeClients.length,
      outstandingVoucherSessions,
      paymentFailedAccounts,
      cancelingAtPeriodEnd,
      failedAttemptsThisMonth,
      failedAttemptsAmountThisMonth,
      sessionsThisMonth: sessionStats,
    },
    recommendations,
  });
};

export const config: Config = { path: "/api/admin/billing/summary" };
