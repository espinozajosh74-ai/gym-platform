import { env as env } from "./secrets.mts";
import { getStore } from "@netlify/blobs";
import { getStripe, VOUCHER_PACKAGES, OVERAGE_SESSION_AMOUNT_CENTS, DUET_OVERAGE_SESSION_AMOUNT_CENTS, SHORT_OVERAGE_SESSION_AMOUNT_CENTS, SHORT_SESSION_MAX_MINUTES, amountWithCardSurcharge } from "./stripe.mts";

export const SESSIONS_STORE = "sessions";

// A cancellation made with at least this much notice before the session's
// start time is free. A cancellation made inside this window (a "late
// cancel") bills exactly like a completed session — the trainer's time was
// already blocked off, so it's treated as a forfeited session, not a freebie.
export const LATE_CANCEL_WINDOW_MS = 30 * 60 * 1000;

// Booking types a trainer can choose when adding a session. A "Fitness
// Assessment" is a free, one-time intake session for a NEW client — it's
// priced at $0, never deducts a voucher, never triggers an overage or
// auto-repurchase charge, and (see sessions-create.mts) can only be booked
// once per client. Every other session is a standard personal training
// session billed through billSession() below.
export type SessionType = "standard" | "fitness_assessment" | "duet";
export const FITNESS_ASSESSMENT_PRICE_CENTS = 0;

export type SessionRecord = {
  id: string;
  trainerEmail: string;
  clientEmail: string | null;
  clientName: string;
  startTime: number; // ms epoch
  endTime: number; // ms epoch
  status: "scheduled" | "completed" | "canceled" | "no_show" | "payment_failed";
  billingType: "voucher" | "overage" | "membership" | "auto_repurchase" | "free_assessment" | "comp" | null;
  billedAmountCents: number | null;
  billingError: string | null;
  seriesId: string | null;
  createdAt: number;
  lateCancel?: boolean;
  // Set on a late cancel made before the session's end time: the session is
  // canceled and flagged, but the charge is held until the session's end time
  // (plus the auto-bill grace period) has passed. See billPendingLateCancel().
  lateCancelPending?: boolean;
  sessionType?: SessionType; // missing on older records = "standard"
};

// A session booked for 30 minutes or less is billed at the 30-minute rate.
export function isShortSession(session: SessionRecord): boolean {
  const minutes = Math.round((session.endTime - session.startTime) / 60000);
  return minutes > 0 && minutes <= SHORT_SESSION_MAX_MINUTES;
}

export function isLateCancellation(session: SessionRecord): boolean {
  return session.startTime - Date.now() < LATE_CANCEL_WINDOW_MS;
}

// Charges a pay-as-you-go session to the trainer's default payment method. Trainers
// must keep a card on file even if their default is a bank account (ACH). If the
// default is ACH and the charge definitively fails, we retry once on the card on
// file (with the card surcharge applied). A bank payment that is still "processing"
// is NOT retried, so the trainer is never charged twice for one session.
// Monthly charge cap (set by an admin on a trainer record as
// trainer.monthlyChargeCap = { month: "YYYY-MM", capCents, spentCents }).
// While the cap is active for the current (Pacific) month, pay-as-you-go and
// late-cancel charges never take the trainer's total above capCents: the charge
// that crosses the cap is reduced to the remainder, and later sessions that
// month are $0. The cap expires on its own when the month changes.
function currentMonthKey(): string {
  const d = new Date(Date.now() - 8 * 60 * 60 * 1000);
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
}
function activeCap(trainer: any): { capCents: number; spentCents: number } | null {
  const c = trainer?.monthlyChargeCap;
  if (!c || c.month !== currentMonthKey() || !(c.capCents > 0)) return null;
  return { capCents: c.capCents, spentCents: c.spentCents || 0 };
}

async function chargeSessionWithFallback(
  trainer: any,
  baseAmountCents: number,
  description: string,
  metadata: Record<string, string>
): Promise<{ ok: boolean; amount: number; error: string | null }> {
  const cap = activeCap(trainer);
  if (!cap) return chargeSessionUncapped(trainer, baseAmountCents, description, metadata, undefined);
  const remaining = cap.capCents - cap.spentCents;
  if (remaining <= 0) return { ok: true, amount: 0, error: null };
  const result = await chargeSessionUncapped(trainer, baseAmountCents, description + " (monthly cap applied)", metadata, remaining);
  if (result.ok && result.amount > 0) {
    try {
      const store = getStore({ name: "trainers", consistency: "strong" });
      const fresh: any = await store.get(trainer.email || metadata.trainerEmail, { type: "json" });
      if (fresh?.monthlyChargeCap) {
        fresh.monthlyChargeCap.spentCents = (fresh.monthlyChargeCap.spentCents || 0) + result.amount;
        await store.setJSON(trainer.email || metadata.trainerEmail, fresh);
        trainer.monthlyChargeCap = fresh.monthlyChargeCap;
      }
    } catch (e) { console.error("Cap tracking error:", e); }
  }
  return result;
}

async function chargeSessionUncapped(
  trainer: any,
  baseAmountCents: number,
  description: string,
  metadata: Record<string, string>,
  maxAmountCents: number | undefined
): Promise<{ ok: boolean; amount: number; error: string | null }> {
  const stripe = getStripe();
  const customerId = trainer.stripeCustomerId;
  const primaryPm = trainer.stripePaymentMethodId;
  if (!customerId || !primaryPm) {
    return { ok: false, amount: 0, error: "No payment method on file for overage billing." };
  }

  const attempt = async (pmId: string, pmType: string | undefined, note: string) => {
    let amount = amountWithCardSurcharge(baseAmountCents, pmType);
    if (maxAmountCents !== undefined && amount > maxAmountCents) amount = maxAmountCents;
    try {
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "usd",
        customer: customerId,
        payment_method: pmId,
        // Name the type explicitly. Without this Stripe falls back to the account's
        // default payment-method list, which rejected bank (ACH) payment methods.
        payment_method_types: [pmType === "us_bank_account" ? "us_bank_account" : "card"],
        off_session: true,
        confirm: true,
        description: description + note,
        metadata,
      });
      if (pi.status === "succeeded") return { ok: true, amount, error: null as string | null, retry: false };
      // "processing" = bank debit submitted and in flight (normal for ACH, clears in a few
      // business days). The charge is real, so treat it as billed. Never retry or fall back
      // to the card, which would double-charge.
      if (pi.status === "processing") return { ok: true, amount, error: null as string | null, retry: false };
      const retry = true;
      return { ok: false, amount, error: "Payment requires additional action.", retry };
    } catch (err: any) {
      return { ok: false, amount, error: err?.message || "Payment failed.", retry: true };
    }
  };

  const first = await attempt(primaryPm, trainer.paymentMethodType, "");
  if (first.ok) return { ok: true, amount: first.amount, error: null };

  const cardPm = trainer.cardPaymentMethodId;
  if (trainer.paymentMethodType === "us_bank_account" && cardPm && cardPm !== primaryPm && first.retry) {
    const second = await attempt(cardPm, "card", " (card on file after bank payment failed)");
    if (second.ok) return { ok: true, amount: second.amount, error: null };
    return { ok: false, amount: second.amount, error: second.error };
  }
  return { ok: false, amount: first.amount, error: first.error };
}

// Shared billing core. If the trainer has an active Unlimited Trainer
// Membership, the session is free — no voucher touched, no charge. Otherwise
// deducts a voucher if the trainer has one. If the balance is empty but the
// trainer opted into auto-repurchase (trainer.autoRepurchasePackage), this
// buys that package off-session first — same charge stripe-buy-voucher.mts
// makes for a manual purchase — then deducts this session's voucher from the
// newly-topped-up balance. Only after both of those are unavailable does it
// fall back to a single-session pay-as-you-go overage charge, and only after
// THAT fails does it mark the session "payment_failed" (visible + retryable)
// rather than leaving it in limbo. `resultStatus` is the status to apply on a
// SUCCESSFUL bill — callers use this to bill a session either as "completed"
// (normal end-of-session auto-billing) or as "canceled" (a late cancellation
// that still forfeits the session).
async function billSession(session: SessionRecord, resultStatus: "completed" | "canceled"): Promise<SessionRecord> {
  // Fitness Assessments are free ($0) — checked before anything touches the
  // trainer's voucher balance or Stripe, so they're never billed, including
  // on a late cancel or a "Retry Billing".
  if (session.sessionType === "fitness_assessment") {
    return { ...session, status: resultStatus, billingType: "free_assessment", billedAmountCents: FITNESS_ASSESSMENT_PRICE_CENTS, billingError: null };
  }

  // Strong consistency is required here: this function does a
  // read-modify-write on trainer.voucherBalance (decrement by 1). Netlify
  // Blobs defaults to eventual consistency (up to 60s to propagate across
  // edge locations), which was silently losing voucher decrements when a
  // trainer store read landed on a stale edge copy right after a prior
  // write. `consistency: "strong"` forces this read to hit the source of
  // truth instead of the edge cache. See
  // https://docs.netlify.com/build/data-and-storage/netlify-blobs/#consistency
  const trainerStore = getStore({ name: "trainers", consistency: "strong" });
  const trainer = await trainerStore.get(session.trainerEmail, { type: "json" });

  if (!trainer) {
    return { ...session, status: "payment_failed", billingError: "Trainer account not found." };
  }

  // Complimentary / test accounts (trainer.billingExempt, set by an admin when
  // inviting): every session is free. No voucher touched, no Stripe call, ever.
  if (trainer.billingExempt) {
    return { ...session, status: resultStatus, billingType: "comp", billedAmountCents: 0, billingError: null };
  }

  // Unlimited Trainer Membership ($1,100/mo) covers every session with no
  // per-session charge — this was previously untracked here, so a trainer
  // paying for Unlimited was still getting charged $28(+3%) overage the
  // moment their voucher balance hit zero, because this function never
  // consulted membershipStatus at all. Checked first, ahead of vouchers, so
  // an Unlimited member's sessions never touch their voucher balance either
  // (vouchers they bought before/alongside the membership are preserved).
  if (trainer.membershipStatus === "active") {
    return { ...session, status: resultStatus, billingType: "membership", billedAmountCents: 0, billingError: null };
  }

  if (session.sessionType === "duet") {
    if ((trainer.duetVoucherBalance ?? 0) > 0) {
      trainer.duetVoucherBalance -= 1;
      await trainerStore.setJSON(session.trainerEmail, trainer);
      return { ...session, status: resultStatus, billingType: "voucher", billedAmountCents: 0, billingError: null };
    }
    const duetResult = await chargeSessionWithFallback(
      trainer,
      DUET_OVERAGE_SESSION_AMOUNT_CENTS,
      (resultStatus === "canceled" ? "Late-cancellation fee (Duet)" : "Pay-as-you-go duet session") + " - " + session.clientName,
      { kind: resultStatus === "canceled" ? "late_cancel_session" : "overage_session", sessionId: session.id, trainerEmail: session.trainerEmail }
    );
    if (!duetResult.ok) {
      return { ...session, status: "payment_failed", billingError: duetResult.error };
    }
    return { ...session, status: resultStatus, billingType: "overage", billedAmountCents: duetResult.amount, billingError: null };
  }

  // 30-minute sessions: use a 30-minute credit (from the $72 4-pack) if the
  // trainer has one, otherwise charge $20 pay-as-you-go. 60-minute vouchers and
  // auto-repurchase are not used for these. Only if the $20 charge can't be made
  // (no payment method or a failed charge) do we fall back to one 60-minute
  // voucher, so the session still gets paid for instead of failing.
  if (isShortSession(session)) {
    if ((trainer.shortVoucherBalance ?? 0) > 0) {
      trainer.shortVoucherBalance -= 1;
      await trainerStore.setJSON(session.trainerEmail, trainer);
      return { ...session, status: resultStatus, billingType: "voucher", billedAmountCents: 0, billingError: null };
    }
    const shortResult = await chargeSessionWithFallback(
      trainer,
      SHORT_OVERAGE_SESSION_AMOUNT_CENTS,
      (resultStatus === "canceled" ? "Late-cancellation fee (30-min)" : "Pay-as-you-go 30-minute session") + " - " + session.clientName,
      { kind: resultStatus === "canceled" ? "late_cancel_session" : "overage_session", sessionId: session.id, trainerEmail: session.trainerEmail, length: "30" }
    );
    if (shortResult.ok) {
      return { ...session, status: resultStatus, billingType: "overage", billedAmountCents: shortResult.amount, billingError: null };
    }
    if ((trainer.voucherBalance ?? 0) > 0) {
      trainer.voucherBalance -= 1;
      await trainerStore.setJSON(session.trainerEmail, trainer);
      return { ...session, status: resultStatus, billingType: "voucher", billedAmountCents: 0, billingError: null };
    }
    return { ...session, status: "payment_failed", billingError: shortResult.error };
  }

  if ((trainer.voucherBalance ?? 0) > 0) {
    trainer.voucherBalance -= 1;
    await trainerStore.setJSON(session.trainerEmail, trainer);
    return { ...session, status: resultStatus, billingType: "voucher", billedAmountCents: 0, billingError: null };
  }

  const customerId = trainer.stripeCustomerId;
  const paymentMethodId = trainer.stripePaymentMethodId;

  // Auto-repurchase: the trainer opted (on the Vouchers page) into
  // auto-buying a package the moment their balance empties, instead of
  // falling through to the pricier single-session overage charge below.
  // Same off-session Stripe charge stripe-buy-voucher.mts makes for a
  // manual purchase — this just triggers that purchase automatically. If it
  // fails for any reason (declined card, Stripe error), we deliberately
  // don't give up here — we fall through to the normal overage/no-payment-
  // method handling below, since a smaller single-session charge on the same
  // card might still succeed even if the larger package charge didn't.
  const autoPkg = trainer.autoRepurchasePackage ? VOUCHER_PACKAGES[trainer.autoRepurchasePackage] : null;
  if (autoPkg && customerId && paymentMethodId && !activeCap(trainer)) {
    try {
      const stripe = getStripe();
      const amount = amountWithCardSurcharge(autoPkg.amountCents, trainer.paymentMethodType);
      const paymentIntent = await stripe.paymentIntents.create({
        amount,
        currency: "usd",
        customer: customerId,
        payment_method: paymentMethodId,
        payment_method_types: [trainer.paymentMethodType === "us_bank_account" ? "us_bank_account" : "card"],
        off_session: true,
        confirm: true,
        description: `Auto-repurchase: ${autoPkg.label} — ${trainer.name || session.trainerEmail}`,
        metadata: {
          kind: "voucher_auto_repurchase",
          package: trainer.autoRepurchasePackage,
          sessions: String(autoPkg.sessions),
          trainerEmail: session.trainerEmail,
        },
      });

      if (paymentIntent.status === "succeeded" || paymentIntent.status === "processing") {
        trainer.voucherBalance = (trainer.voucherBalance ?? 0) + autoPkg.sessions - 1;
        await trainerStore.setJSON(session.trainerEmail, trainer);
        return { ...session, status: resultStatus, billingType: "auto_repurchase", billedAmountCents: amount, billingError: null };
      }
    } catch {
      // Fall through intentionally — see comment above.
    }
  }

  if (!customerId || !paymentMethodId) {
    return { ...session, status: "payment_failed", billingError: "No payment method on file for overage billing." };
  }

  const overage = await chargeSessionWithFallback(
    trainer,
    OVERAGE_SESSION_AMOUNT_CENTS,
    `${resultStatus === "canceled" ? "Late-cancellation fee" : "Pay-as-you-go session"} — ${session.clientName}`,
    { kind: resultStatus === "canceled" ? "late_cancel_session" : "overage_session", sessionId: session.id, trainerEmail: session.trainerEmail }
  );
  if (!overage.ok) {
    return { ...session, status: "payment_failed", billingError: overage.error };
  }
  return { ...session, status: resultStatus, billingType: "overage", billedAmountCents: overage.amount, billingError: null };
}

// This is the automation our gym asked for: a session that ends should
// bill itself without a trainer having to remember to do anything. Both the
// manual "Mark Complete" button and the unattended cron job below call this
// same function so the billing behavior never diverges between the two paths.
export async function completeSessionAndBill(session: SessionRecord): Promise<SessionRecord> {
  return billSession(session, "completed");
}

// Cancellation policy: 30+ minutes' notice before the session start = free,
// no voucher deducted and no charge. Less than 30 minutes' notice = a late
// cancel, billed exactly like a completed session, since the trainer's slot
// was already blocked off. The late-cancel charge is only processed once the
// session's scheduled end time has passed: a late cancel made before then is
// saved as canceled + lateCancelPending and billed later by the auto-bill cron
// (billPendingLateCancel). A cancel made after the session's end time bills
// immediately.
export async function cancelSessionAndBill(session: SessionRecord): Promise<SessionRecord> {
  if (!isLateCancellation(session)) {
    return { ...session, status: "canceled", billingType: null, billedAmountCents: null, billingError: null, lateCancel: false, lateCancelPending: false };
  }
  if (Date.now() < session.endTime) {
    return { ...session, status: "canceled", billingType: null, billedAmountCents: null, billingError: null, lateCancel: true, lateCancelPending: true };
  }
  const billed = await billSession(session, "canceled");
  return { ...billed, lateCancel: true, lateCancelPending: false };
}

// Called by the auto-bill cron for canceled sessions flagged lateCancelPending
// once their end time (plus grace) has passed. Bills the held late-cancel charge.
// If billing fails the session becomes "payment_failed" (visible and retryable),
// same as any other session.
export async function billPendingLateCancel(session: SessionRecord): Promise<SessionRecord> {
  const billed = await billSession(session, "canceled");
  return { ...billed, lateCancel: true, lateCancelPending: false };
}

// ---- Admin billing tools (Admin -> Session Billing) ----
// Lets an admin collect on a session that failed to bill, or on a session a
// trainer forgot to put on the calendar. `method`:
//   "auto"    -> the normal rules above (Unlimited free, voucher first, then pay-as-you-go)
//   "voucher" -> pull one session from the trainer's balance only (30-min credit or
//                60-min voucher for a 30-min session, Duet voucher for Duet); never charges
//   "charge"  -> charge the trainer's payment method the pay-as-you-go rate only
//                ($30, $20 for 30-min, $41 Duet); never touches vouchers
// Unlimited and complimentary trainers are never charged or pulled from.
export type AdminBillMethod = "auto" | "voucher" | "charge";

export function payAsYouGoCents(session: SessionRecord): number {
  if (session.sessionType === "duet") return DUET_OVERAGE_SESSION_AMOUNT_CENTS;
  if (isShortSession(session)) return SHORT_OVERAGE_SESSION_AMOUNT_CENTS;
  return OVERAGE_SESSION_AMOUNT_CENTS;
}

export async function adminBillSession(
  session: SessionRecord,
  method: AdminBillMethod,
  resultStatus: "completed" | "canceled"
): Promise<SessionRecord> {
  if (method === "auto") return billSession(session, resultStatus);
  if (session.sessionType === "fitness_assessment") {
    return { ...session, status: resultStatus, billingType: "free_assessment", billedAmountCents: 0, billingError: null };
  }
  const trainerStore = getStore({ name: "trainers", consistency: "strong" });
  const trainer: any = await trainerStore.get(session.trainerEmail, { type: "json" });
  if (!trainer) return { ...session, status: "payment_failed", billingError: "Trainer account not found." };
  if (trainer.billingExempt) return { ...session, status: resultStatus, billingType: "comp", billedAmountCents: 0, billingError: null };
  if (trainer.membershipStatus === "active") {
    return { ...session, status: resultStatus, billingType: "membership", billedAmountCents: 0, billingError: null };
  }

  if (method === "voucher") {
    const fields = session.sessionType === "duet"
      ? ["duetVoucherBalance"]
      : isShortSession(session) ? ["shortVoucherBalance", "voucherBalance"] : ["voucherBalance"];
    const field = fields.find((f) => (trainer[f] ?? 0) > 0);
    if (!field) {
      return { ...session, status: "payment_failed", billingError: "No matching vouchers left on this trainer's account." };
    }
    trainer[field] -= 1;
    await trainerStore.setJSON(session.trainerEmail, trainer);
    return { ...session, status: resultStatus, billingType: "voucher", billedAmountCents: 0, billingError: null };
  }

  const result = await chargeSessionWithFallback(
    trainer,
    payAsYouGoCents(session),
    (resultStatus === "canceled" ? "Late-cancellation fee" : "Session added by " + (env("BUSINESS_NAME") || "our gym") + "") + " - " + session.clientName,
    { kind: resultStatus === "canceled" ? "late_cancel_session" : "overage_session", sessionId: session.id, trainerEmail: session.trainerEmail, addedBy: "admin" }
  );
  if (!result.ok) return { ...session, status: "payment_failed", billingError: result.error };
  return { ...session, status: resultStatus, billingType: "overage", billedAmountCents: result.amount, billingError: null };
}
