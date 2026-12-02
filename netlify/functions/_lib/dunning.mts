import { env as env } from "./secrets.mts";
import { tstore, getConfig } from "./tenant.mts";
import { SESSIONS_STORE, adminBillSession, type SessionRecord } from "./sessions.mts";
import { sendEmail, sendSms } from "./mailer.mts";
import { notifyTeam } from "./notify.mts";

// ---------------------------------------------------------------------------
// Automated dunning (failed-payment recovery).
//
//  Sessions that fail to bill ("payment_failed") are retried automatically on a
//  schedule (config.dunning.retryAfterDays, default day 1, 3, 5, 7), the trainer
//  is emailed each time with a link to fix their payment method, and after
//  config.dunning.holdAfterFailures failed attempts the trainer is put on a
//  billing hold (cannot schedule new sessions) until the balance clears.
//
//  Subscription invoices that fail (clients/trainers) are tracked from the Stripe
//  webhook: Stripe's own Smart Retries do the retrying; we send the reminders and
//  mark them recovered when the invoice is paid.
// ---------------------------------------------------------------------------

export type DunningRecord = {
  id: string; kind: "session" | "invoice"; refId: string; email: string; name: string; amountCents: number;
  attempts: number; firstFailedAt: number; lastAttemptAt: number | null; nextRetryAt: number | null; lastError: string | null;
  status: "open" | "recovered" | "held" | "waived"; notices: number; description: string;
};

const DAY = 24 * 3600 * 1000;
const store = () => tstore("dunning");

export async function allDunning(): Promise<DunningRecord[]> {
  const s = store();
  const { blobs } = await s.list();
  return (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean) as DunningRecord[];
}

function scheduleNext(retryAfterDays: number[], attempts: number, base: number): number | null {
  // attempts = failed attempts so far (the original failure counts as 1).
  const idx = attempts - 1;
  if (idx >= retryAfterDays.length) return null;
  return base + (retryAfterDays[idx] - (idx > 0 ? retryAfterDays[idx - 1] : 0)) * DAY;
}

async function setHold(email: string, on: boolean, reason = ""): Promise<boolean> {
  const t: any = await tstore("trainers").get(email, { type: "json" });
  if (!t) return false;
  if (!!t.billingHold === on) return false;
  t.billingHold = on; t.billingHoldReason = on ? reason : null; t.billingHoldAt = on ? Date.now() : null;
  await tstore("trainers").setJSON(email, t);
  return true;
}

// Release the hold once the trainer has no open dunning items left.
async function maybeReleaseHold(email: string) {
  const open = (await allDunning()).filter((d) => d.email === email && (d.status === "open" || d.status === "held"));
  if (!open.length) await setHold(email, false);
}

function portalUrl(cfg: any): string { return `${cfg.business.websiteUrl}/trainer-portal.html`; }

async function notify(cfg: any, d: DunningRecord, final: boolean) {
  const amt = "$" + (d.amountCents / 100).toFixed(2);
  const first = (d.name || "there").split(" ")[0];
  const text = final
    ? `Hi ${first},\n\nWe've tried ${amt} (${d.description}) ${d.attempts} times without success. To keep scheduling, please update your payment method here: ${portalUrl(cfg)}\n\nYour scheduling is paused until it clears. Reply if you need help.\n\n${cfg.business.name}`
    : `Hi ${first},\n\nA charge of ${amt} (${d.description}) didn't go through${d.lastError ? " (" + d.lastError + ")" : ""}. We'll try again automatically, or you can fix it now: ${portalUrl(cfg)}\n\n${cfg.business.name}`;
  if (cfg.dunning.emailTrainer) await sendEmail({ to: d.email, transactional: true, kind: "dunning", subject: final ? "Action needed: payment failed, scheduling paused" : "Payment didn't go through", text });
}

// Called by the cron. Returns a small summary.
export async function runDunning(now = Date.now()): Promise<{ created: number; retried: number; recovered: number; held: number }> {
  const cfg = await getConfig();
  const out = { created: 0, retried: 0, recovered: 0, held: 0 };
  if (!cfg.dunning.enabled) return out;
  const sStore = tstore(SESSIONS_STORE);
  const { blobs } = await sStore.list();
  const dun = new Map((await allDunning()).map((d) => [d.id, d]));

  for (const b of blobs) {
    const sess = (await sStore.get(b.key, { type: "json" })) as SessionRecord | null;
    if (!sess) continue;
    const id = `session:${sess.id}`;
    let d = dun.get(id);

    // A session that was fixed some other way (retry/waive/voucher in the admin tool) closes its record.
    if (d && (d.status === "open" || d.status === "held") && sess.status !== "payment_failed") {
      d.status = sess.billingType === "comp" ? "waived" : "recovered"; d.nextRetryAt = null; await store().setJSON(id, d); out.recovered++;
      await maybeReleaseHold(d.email);
      continue;
    }
    if (sess.status !== "payment_failed") continue;

    if (!d) {
      const trainer: any = await tstore("trainers").get(sess.trainerEmail, { type: "json" });
      d = {
        id, kind: "session", refId: sess.id, email: sess.trainerEmail, name: trainer?.name || sess.trainerEmail, amountCents: 3000,
        attempts: 1, firstFailedAt: now, lastAttemptAt: now, nextRetryAt: scheduleNext(cfg.dunning.retryAfterDays, 1, now), lastError: sess.billingError,
        status: "open", notices: 0, description: `${sess.lateCancel ? "late cancel" : "session"} with ${sess.clientName}`,
      };
      d.notices++; await notify(cfg, d, false);
      await store().setJSON(id, d); dun.set(id, d); out.created++;
      continue;
    }
    if (d.status === "waived" || d.status === "recovered") {
      // Failed again after being closed: reopen.
      d.status = "open"; d.attempts = 1; d.nextRetryAt = scheduleNext(cfg.dunning.retryAfterDays, 1, now);
    }
    if (!d.nextRetryAt || d.nextRetryAt > now) continue;

    let result: SessionRecord;
    try { result = await adminBillSession(sess, "auto", sess.lateCancel ? "canceled" : "completed"); }
    catch (e: any) { result = { ...sess, status: "payment_failed", billingError: e?.message || "Charge error." }; }
    d.lastAttemptAt = now;
    if (result.status !== "payment_failed") {
      await sStore.setJSON(sess.id, result);
      d.status = "recovered"; d.nextRetryAt = null; await store().setJSON(id, d); out.recovered++; out.retried++;
      await maybeReleaseHold(d.email);
      continue;
    }
    d.attempts++; d.lastError = result.billingError || d.lastError; out.retried++;
    d.nextRetryAt = scheduleNext(cfg.dunning.retryAfterDays, d.attempts, now);
    const reachedHold = d.attempts >= cfg.dunning.holdAfterFailures;
    if (reachedHold && d.status !== "held") {
      d.status = "held";
      if (await setHold(d.email, true, `Payment failed ${d.attempts} times`)) {
        out.held++;
        notifyTeam({ subject: `[${env("BUSINESS_NAME") || "our gym"}] Billing hold: ${d.name}`, text: `${d.name} (${d.email}) was put on a billing hold after ${d.attempts} failed charges. They can't schedule until it clears.` }).catch(() => {});
      }
    }
    d.notices++; await notify(cfg, d, reachedHold);
    await store().setJSON(id, d);
  }
  return out;
}

// ---- Stripe subscription invoice failures (called from stripe-webhook.mts) ----
export async function recordInvoiceFailure(inv: { id: string; email?: string; name?: string; amountCents: number; description?: string; error?: string; role?: string }) {
  if (!inv.email) return;
  const cfg = await getConfig();
  if (!cfg.dunning.enabled) return;
  const id = `invoice:${inv.id}`;
  const existing: DunningRecord | null = await store().get(id, { type: "json" });
  const now = Date.now();
  const d: DunningRecord = existing || { id, kind: "invoice", refId: inv.id, email: inv.email.toLowerCase(), name: inv.name || inv.email, amountCents: inv.amountCents, attempts: 0, firstFailedAt: now, lastAttemptAt: null, nextRetryAt: null, lastError: null, status: "open", notices: 0, description: inv.description || "membership payment" };
  d.attempts++; d.lastAttemptAt = now; d.lastError = inv.error || d.lastError; d.status = "open";
  const portal = inv.role === "trainer" ? `${cfg.business.websiteUrl}/trainer-portal.html` : `${cfg.business.websiteUrl}/client-portal.html`;
  const first = (d.name || "there").split(" ")[0];
  d.notices++;
  await sendEmail({ to: d.email, transactional: true, kind: "dunning", subject: "Your payment didn't go through", text: `Hi ${first},\n\nYour ${d.description} payment of $${(d.amountCents / 100).toFixed(2)} didn't go through. It only takes a minute to update your card: ${portal}\n\nWe'll retry automatically too.\n\n${cfg.business.name}` });
  await store().setJSON(id, d);
}

export async function recordInvoiceRecovered(invoiceId: string, email?: string) {
  const d: DunningRecord | null = await store().get(`invoice:${invoiceId}`, { type: "json" });
  if (d && d.status !== "recovered") { d.status = "recovered"; await store().setJSON(d.id, d); }
  if (email) {
    // any earlier open invoice items for this person are also closed by a successful payment
    for (const x of await allDunning()) if (x.kind === "invoice" && x.email === email.toLowerCase() && x.status === "open") { x.status = "recovered"; await store().setJSON(x.id, x); }
  }
}

export async function dunningAction(id: string, action: "retry" | "waive" | "release_hold"): Promise<{ ok: boolean; message: string }> {
  const d: DunningRecord | null = await store().get(id, { type: "json" });
  if (!d) return { ok: false, message: "Not found." };
  if (action === "release_hold") { await setHold(d.email, false); if (d.status === "held") { d.status = "open"; await store().setJSON(id, d); } return { ok: true, message: "Hold released." }; }
  if (action === "waive") { d.status = "waived"; d.nextRetryAt = null; await store().setJSON(id, d); await maybeReleaseHold(d.email); return { ok: true, message: "Marked waived (no further retries)." }; }
  if (d.kind !== "session") return { ok: false, message: "Subscription invoices retry through Stripe." };
  const sess = (await tstore(SESSIONS_STORE).get(d.refId, { type: "json" })) as SessionRecord | null;
  if (!sess) return { ok: false, message: "Session not found." };
  let r: SessionRecord;
  try { r = await adminBillSession(sess, "auto", sess.lateCancel ? "canceled" : "completed"); }
  catch (e: any) { r = { ...sess, status: "payment_failed", billingError: e?.message || "Charge error." }; }
  if (r.status === "payment_failed") { d.attempts++; d.lastError = r.billingError; d.lastAttemptAt = Date.now(); await store().setJSON(id, d); return { ok: false, message: r.billingError || "Charge failed." }; }
  await tstore(SESSIONS_STORE).setJSON(sess.id, r);
  d.status = "recovered"; d.nextRetryAt = null; await store().setJSON(id, d); await maybeReleaseHold(d.email);
  return { ok: true, message: "Collected." };
}
