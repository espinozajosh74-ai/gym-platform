import { tstore, getConfig, renderTemplate, type TenantConfig } from "./tenant.mts";
import { sendEmail, sendSms } from "./mailer.mts";
import { activityByClient } from "./activity.mts";
import { adjustCredits } from "./credits.mts";
import { zonedMs, ymdIn } from "./time.mts";

// ---------------------------------------------------------------------------
// Marketing automation: welcome, win-back, low credits/vouchers, renewal
// reminder, birthday, review request, no-show recovery, and the client
// referral reward. Runs once a day from automations-cron.mts. Every rule is
// opt-out per business (config.automations.<rule>.enabled) and editable in
// Admin -> Automations. Each person gets each rule at most once per cooldown
// (tracked in the "automation-sent" store) and unsubscribes are honored.
// ---------------------------------------------------------------------------

const DAY = 24 * 3600 * 1000;
const COOLDOWN_DAYS: Record<string, number> = { welcome: 3650, win_back: 45, low_credits: 14, low_vouchers: 14, renewal_reminder: 20, birthday: 330, review_request: 3650, noshow_recovery: 7 };

export type RunSummary = Record<string, { eligible: number; sent: number; skipped: number }>;

async function readStore(name: string): Promise<any[]> {
  const s = tstore(name);
  const { blobs } = await s.list();
  return (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
}

async function alreadySent(rule: string, email: string, now: number): Promise<boolean> {
  const r: any = await tstore("automation-sent").get(`${rule}:${email}`, { type: "json" });
  return !!r && now - r.at < (COOLDOWN_DAYS[rule] || 30) * DAY;
}
async function markSent(rule: string, email: string, now: number) {
  await tstore("automation-sent").setJSON(`${rule}:${email}`, { rule, email, at: now });
}

function vars(cfg: TenantConfig, p: any, extra: Record<string, any> = {}) {
  const site = cfg.business.websiteUrl;
  return {
    business: cfg.business.name, firstName: String(p.name || "there").split(" ")[0], name: p.name || "", email: p.email || "",
    bookingUrl: `${site}/schedule.html`, portalUrl: `${site}/client-portal.html`,
    reviewUrl: cfg.business.googleReviewUrl || `${site}/review.html`, ...extra,
  };
}

// Pure eligibility pickers (exported for tests).
export function pickWinBack(act: Record<string, any>, days: number, now: number): string[] {
  return Object.values(act).filter((a: any) => a.count >= 1 && now - a.lastAt >= days * DAY && now - a.lastAt <= 120 * DAY).map((a: any) => a.email);
}

export async function runAutomations(opts: { dryRun?: boolean; now?: number; only?: string } = {}): Promise<RunSummary> {
  const now = opts.now || Date.now();
  const cfg = await getConfig();
  const A = cfg.automations;
  const summary: RunSummary = {};
  const bump = (rule: string, k: "eligible" | "sent" | "skipped") => { (summary[rule] = summary[rule] || { eligible: 0, sent: 0, skipped: 0 })[k]++; };

  const deliver = async (rule: string, person: any, extra: Record<string, any> = {}) => {
    if (opts.only && opts.only !== rule) return;
    const r = A[rule];
    if (!r || !r.enabled || !person.email) return;
    const email = String(person.email).toLowerCase();
    bump(rule, "eligible");
    if (await alreadySent(rule, email, now)) { bump(rule, "skipped"); return; }
    if (opts.dryRun) return;
    const v = vars(cfg, person, extra);
    const res = await sendEmail({ to: email, kind: rule, subject: renderTemplate(r.subject, v), text: renderTemplate(r.body, v) });
    // Mark as handled when delivered or when the person opted out; leave unconfigured/failed ones to retry tomorrow.
    if (res.ok || res.status === "skipped_unsubscribed") await markSent(rule, email, now);
    bump(rule, res.ok ? "sent" : "skipped");
  };

  const clients = (await readStore("clients")).filter((c) => c.status === "active" && c.email);
  const act = await activityByClient(cfg.business.timezone, now);

  // welcome: joined within the last 2 days
  for (const c of clients) if (c.createdAt && now - c.createdAt < 2 * DAY) await deliver("welcome", c);

  // win-back: trained before, then went quiet
  if (A.win_back?.enabled) {
    const byEmail = Object.fromEntries(clients.map((c) => [String(c.email).toLowerCase(), c]));
    for (const email of pickWinBack(act, A.win_back.days || 21, now)) if (byEmail[email]) await deliver("win_back", byEmail[email]);
  }

  // low credits (clients on credits) / low vouchers (trainers on packages)
  if (A.low_credits?.enabled) for (const c of clients) if (typeof c.credits === "number" && c.credits <= (A.low_credits.sessions ?? 2) && (c.creditsEverBought || c.credits > 0 || act[String(c.email).toLowerCase()])) await deliver("low_credits", c, { credits: c.credits });
  if (A.low_vouchers?.enabled) {
    for (const t of (await readStore("trainers")).filter((t) => t.status === "active" && !t.billingExempt && t.membershipStatus !== "active" && !t.autoRepurchasePackage)) {
      const bal = t.voucherBalance ?? 0;
      if (t.everBoughtVoucher || t.voucherPurchasedAt || bal > 0) if (bal <= (A.low_vouchers.sessions ?? 2)) await deliver("low_vouchers", t, { credits: bal });
    }
  }

  // renewal reminder: any active subscription renewing within N days and not set to cancel
  if (A.renewal_reminder?.enabled) {
    const within = (A.renewal_reminder.days ?? 3) * DAY;
    const slots: [string, string, string][] = [["membershipStatus", "currentPeriodEnd", "cancelAtPeriodEnd"], ["coldPlungeStatus", "coldPlungeCurrentPeriodEnd", "coldPlungeCancelAtPeriodEnd"], ["smallGroupStatus", "smallGroupCurrentPeriodEnd", "smallGroupCancelAtPeriodEnd"], ["contrastTherapyStatus", "contrastTherapyCurrentPeriodEnd", "contrastTherapyCancelAtPeriodEnd"]];
    for (const c of clients) {
      for (const [st, end, canc] of slots) {
        let e = c[end]; if (e && e < 1e12) e *= 1000; // tolerate seconds
        if (c[st] === "active" && !c[canc] && e && e > now && e - now <= within) {
          await deliver("renewal_reminder", c, { renewDate: new Date(e).toLocaleDateString("en-US", { timeZone: cfg.business.timezone, month: "long", day: "numeric" }) });
          break;
        }
      }
    }
  }

  // birthday: client.birthday = "MM-DD"
  if (A.birthday?.enabled) {
    const md = ymdIn(now, cfg.business.timezone).slice(5);
    for (const c of clients) if (c.birthday === md) await deliver("birthday", c);
  }

  // review request after N sessions
  if (A.review_request?.enabled) {
    const n = A.review_request.sessions ?? 3;
    for (const c of clients) { const a = act[String(c.email).toLowerCase()]; if (a && a.count >= n) await deliver("review_request", c, { sessions: a.count }); }
  }

  // referral reward: the referred friend has trained at least once
  if (cfg.referrals.enabled && (!opts.only || opts.only === "referral_reward") && !opts.dryRun) {
    for (const c of clients) {
      if (!c.referredBy || c.referralRewarded) continue;
      const a = act[String(c.email).toLowerCase()];
      if (!a || a.count < 1) continue;
      const referrer = clients.find((x) => String(x.email).toLowerCase() === String(c.referredBy).toLowerCase());
      if (!referrer) continue;
      const r = await adjustCredits(referrer.email, cfg.referrals.rewardCredits, `Referral reward: ${c.name || c.email} joined`, c.email, "system");
      if (r.ok) {
        const fresh: any = await tstore("clients").get(String(c.email).toLowerCase(), { type: "json" });
        if (fresh) { fresh.referralRewarded = true; await tstore("clients").setJSON(String(c.email).toLowerCase(), fresh); }
        bump("referral_reward", "sent");
        await sendEmail({ to: referrer.email, transactional: true, kind: "referral_reward", subject: "You earned a free session", text: `Hi ${String(referrer.name || "there").split(" ")[0]},\n\n${c.name || "Your friend"} just trained with us, so we added ${cfg.referrals.rewardCredits} session credit to your account. Thank you for spreading the word!\n\n${cfg.business.name}` });
      }
    }
  }

  // no-show recovery for pipeline leads whose booked appointment passed with no check-in
  if (A.noshow_recovery?.enabled && cfg.pipeline.noShowRecovery) {
    for (const card of await readStore("pipeline")) {
      if (card.stage === "booked" && card.apptAt && card.apptAt < now - 2 * 3600 * 1000 && card.email) {
        await deliver("noshow_recovery", card);
        if (!opts.dryRun) { card.stage = "no_show"; card.updatedAt = now; (card.activity ||= []).push({ at: now, text: "No-show: recovery message sent" }); await tstore("pipeline").setJSON(card.id, card); }
      }
    }
  }
  return summary;
}
