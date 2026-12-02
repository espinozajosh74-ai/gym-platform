import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";
import { getStripe } from "./stripe.mts";
import { env } from "./secrets.mts";

declare const Netlify: any;

// Trainer-to-trainer referral program.
//
// Rule: a trainer earns a $250 credit ONLY when a trainer they referred
// starts (and pays for) the Unlimited Trainer Membership. Voucher-only
// trainers, trial weeks, and applications alone never earn a credit.
//
// How a referral is tracked:
//   1. Every trainer gets a stable referral code (shown in the Trainer Portal)
//      and a link: /trainer-trial?ref=CODE
//   2. A trainer who applies for the Free Trial Week through that link gets
//      `referredBy` saved on their application (trainer-trial-applications).
//   3. When that trainer's first Unlimited Membership invoice is paid
//      (start-membership + the Stripe webhook both call
//      maybeIssueReferralCredit; it is idempotent), the referrer gets the
//      credit: a -$250 Stripe customer balance adjustment, which Stripe applies
//      automatically to their next invoice, plus a ledger entry the portal shows.

export const REFERRAL_CREDIT_CENTS = 25000;
export const CODES_STORE = "trainer-referral-codes";
export const APPLICATIONS_STORE = "trainer-trial-applications";

export function referralCodeFor(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 8).toUpperCase();
}

// Registers code -> email so the trial application can resolve who referred them.
export async function ensureReferralCode(email: string): Promise<string> {
  const code = referralCodeFor(email);
  const store = getStore({ name: CODES_STORE, consistency: "strong" });
  const existing = await store.get(code, { type: "json" });
  if (!existing) await store.setJSON(code, { email: email.toLowerCase(), createdAt: Date.now() });
  return code;
}

export async function resolveReferralCode(code: string): Promise<string | null> {
  const clean = (code || "").trim().toUpperCase();
  if (!/^[0-9A-F]{8}$/.test(clean)) return null;
  const store = getStore({ name: CODES_STORE, consistency: "strong" });
  const rec: any = await store.get(clean, { type: "json" });
  return rec?.email || null;
}

async function notifyHello(subject: string, text: string) {
  const apiKey = env("RESEND_API_KEY");
  if (!apiKey) return;
  const from = env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>";
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [(env("SUPPORT_EMAIL") || "")], subject, text }),
    });
  } catch {}
}
export { notifyHello };

// Call after a trainer's Unlimited Membership is confirmed paid. Safe to call
// more than once: the referred trainer's record is flagged after the first
// credit, and the Stripe balance adjustment uses an idempotency key.
export async function maybeIssueReferralCredit(referredEmail: string): Promise<void> {
  const email = referredEmail.toLowerCase();
  const trainers = getStore({ name: "trainers", consistency: "strong" });
  const referred: any = await trainers.get(email, { type: "json" });
  if (!referred) return;
  if (referred.referralCreditIssued) return;
  if (referred.membershipPlan !== "unlimited" || referred.membershipStatus !== "active") return;

  let referrerEmail: string | null = referred.referredBy || null;
  if (!referrerEmail) {
    const apps = getStore({ name: APPLICATIONS_STORE, consistency: "strong" });
    const app: any = await apps.get(email, { type: "json" });
    referrerEmail = app?.referredBy || null;
  }
  if (!referrerEmail || referrerEmail === email) return;

  const referrer: any = await trainers.get(referrerEmail, { type: "json" });
  if (!referrer) return;

  // Mark the referred trainer first so a concurrent webhook can't double-issue.
  referred.referralCreditIssued = true;
  referred.referredBy = referrerEmail;
  await trainers.setJSON(email, referred);

  const entry: any = {
    referredEmail: email,
    referredName: referred.name || email,
    amountCents: REFERRAL_CREDIT_CENTS,
    earnedAt: Date.now(),
    status: "pending",
  };

  if (referrer.stripeCustomerId) {
    try {
      const stripe = getStripe();
      await stripe.customers.createBalanceTransaction(
        referrer.stripeCustomerId,
        {
          amount: -REFERRAL_CREDIT_CENTS,
          currency: "usd",
          description: `Trainer referral credit: ${entry.referredName} joined Unlimited`,
          metadata: { kind: "trainer_referral", referredEmail: email },
        },
        { idempotencyKey: `trainer-referral-${email}` }
      );
      entry.status = "applied";
    } catch (err) {
      console.error("Referral credit balance transaction failed:", err);
    }
  }

  const fresh: any = (await trainers.get(referrerEmail, { type: "json" })) || referrer;
  fresh.referralCredits = Array.isArray(fresh.referralCredits) ? fresh.referralCredits : [];
  if (!fresh.referralCredits.some((c: any) => c.referredEmail === email)) {
    fresh.referralCredits.push(entry);
    await trainers.setJSON(referrerEmail, fresh);
  }

  await notifyHello(
    `Referral credit earned: ${fresh.name || referrerEmail}`,
    `${entry.referredName} (${email}) just started the Unlimited Trainer Membership.\n\n` +
      `Referrer: ${fresh.name || ""} (${referrerEmail})\nCredit: $250 — ` +
      (entry.status === "applied"
        ? "added to their Stripe balance; it applies automatically to their next invoice."
        : "NOT applied automatically (no Stripe customer on file). Apply it manually.")
  );
}
