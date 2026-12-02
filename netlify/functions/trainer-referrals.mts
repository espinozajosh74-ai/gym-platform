import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { ensureReferralCode, APPLICATIONS_STORE, REFERRAL_CREDIT_CENTS } from "./_lib/referrals.mts";
import type { Config } from "@netlify/functions";

// Powers the "Refer a Trainer" card in the Trainer Portal: the trainer's
// referral link, everyone who applied through it, where each one stands, and
// the $250 credits earned (only for referrals who started Unlimited).
export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const trainers = getStore({ name: "trainers", consistency: "strong" });
  const me: any = await trainers.get(session.email, { type: "json" });
  if (!me || me.status !== "active") return json({ error: "Not signed in." }, { status: 401 });

  const code = await ensureReferralCode(me.email);
  const url = new URL(req.url);
  const link = `${url.protocol}//${url.host}/trainer-trial?ref=${code}`;

  const apps = getStore({ name: APPLICATIONS_STORE, consistency: "strong" });
  const { blobs } = await apps.list();
  const referrals: any[] = [];
  for (const b of blobs) {
    const app: any = await apps.get(b.key, { type: "json" });
    if (!app || app.referredBy !== me.email) continue;
    const t: any = await trainers.get(app.email, { type: "json" });
    let stage = "Applied";
    if (t?.status === "invited") stage = "Invited";
    if (t?.status === "active") stage = "Trainer account active";
    if (t?.membershipPlan === "unlimited" && t?.membershipStatus === "active") stage = "On Unlimited";
    if (t?.referralCreditIssued) stage = "On Unlimited — credit earned";
    referrals.push({ name: app.name, stage, appliedAt: app.createdAt });
  }
  referrals.sort((a, b) => (b.appliedAt || 0) - (a.appliedAt || 0));

  const credits = (Array.isArray(me.referralCredits) ? me.referralCredits : []).map((c: any) => ({
    name: c.referredName,
    amountCents: c.amountCents,
    earnedAt: c.earnedAt,
    status: c.status,
  }));
  const totalEarnedCents = credits.reduce((s: number, c: any) => s + (c.amountCents || 0), 0);

  return json({ code, link, creditPerReferralCents: REFERRAL_CREDIT_CENTS, totalEarnedCents, credits, referrals });
};

export const config: Config = { path: "/api/trainers/referrals" };
