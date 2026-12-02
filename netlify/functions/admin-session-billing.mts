import { env as env } from "./_lib/secrets.mts";
import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import {
  SESSIONS_STORE, adminBillSession, isShortSession, payAsYouGoCents,
  type AdminBillMethod, type SessionRecord,
} from "./_lib/sessions.mts";
import { zonedTimeToUtcMs } from "./_lib/coldPlunge.mts";
import { amountWithCardSurcharge } from "./_lib/stripe.mts";
import { sendEmail } from "./_lib/reset.mts";
import type { Config } from "@netlify/functions";

// Admin -> Session Billing.
// GET  -> sessions that failed to bill, every trainer's balances, and recent admin billing actions
// POST { action: "retry" | "voucher" | "charge" | "waive", sessionId, note }
//      -> collect on a failed session (retry = normal rules), or waive it (note required)
// POST { action: "add", trainerEmail, clientName, date, time, minutes, sessionType, method, note, notifyTrainer, confirm }
//      -> log a session the trainer forgot to put on the calendar and bill it.
//         Without confirm: true it only returns a preview of what would happen.
const METHODS: AdminBillMethod[] = ["auto", "voucher", "charge"];
const money = (c: number) => "$" + (c / 100).toFixed(2);

function whenLabel(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
function lengthLabel(s: any): string {
  const m = Math.round((s.endTime - s.startTime) / 60000);
  return m + " min" + (s.sessionType === "duet" ? " Duet" : "");
}
function trainerView(t: any) {
  const hasPm = !!(t.stripeCustomerId && t.stripePaymentMethodId);
  return {
    email: t.email, name: t.name || t.email, status: t.status,
    voucherBalance: t.voucherBalance ?? 0, shortVoucherBalance: t.shortVoucherBalance ?? 0, duetVoucherBalance: t.duetVoucherBalance ?? 0,
    unlimited: t.membershipStatus === "active", comp: !!t.billingExempt, hasPaymentMethod: hasPm, paymentMethodType: t.paymentMethodType || null,
  };
}
function sessionView(s: any, names: Record<string, string>) {
  return {
    id: s.id, trainerEmail: s.trainerEmail, trainerName: names[s.trainerEmail] || s.trainerEmail, clientName: s.clientName,
    when: whenLabel(s.startTime), startTime: s.startTime, length: lengthLabel(s), sessionType: s.sessionType || "standard",
    status: s.status, lateCancel: !!s.lateCancel, billingType: s.billingType, billedAmountCents: s.billedAmountCents,
    billingError: s.billingError, adminAdded: s.adminAdded || null, adminLog: s.adminLog || [],
  };
}
// What a bill would do, without doing it.
function previewBill(t: any, s: SessionRecord, method: AdminBillMethod): string {
  if (s.sessionType === "fitness_assessment") return "Free fitness assessment. Nothing is charged.";
  if (t.billingExempt) return "Complimentary account. Nothing is charged.";
  if (t.membershipStatus === "active") return "Unlimited trainer. The session is included, nothing is charged.";
  const short = isShortSession(s), duet = s.sessionType === "duet";
  const fields = duet ? ["duetVoucherBalance"] : short ? ["shortVoucherBalance", "voucherBalance"] : ["voucherBalance"];
  const field = fields.find((f) => (t[f] ?? 0) > 0);
  const label: Record<string, string> = { voucherBalance: "60-minute voucher", shortVoucherBalance: "30-minute credit", duetVoucherBalance: "Duet voucher" };
  const charge = money(amountWithCardSurcharge(payAsYouGoCents(s), t.paymentMethodType)) + (t.paymentMethodType === "us_bank_account" ? " to their bank account" : " to their card");
  const hasPm = !!(t.stripeCustomerId && t.stripePaymentMethodId);
  if (method === "voucher") return field ? `Pulls 1 ${label[field]} (${t[field]} left now, ${t[field] - 1} after).` : "Can't: no matching vouchers left on this account.";
  if (method === "charge") return hasPm ? `Charges ${charge}.` : "Can't: no payment method on file.";
  if (short && !duet) {
    if ((t.shortVoucherBalance ?? 0) > 0) return `Pulls 1 30-minute credit (${t.shortVoucherBalance} left now).`;
    if (hasPm) return `Charges ${charge}.`;
    return (t.voucherBalance ?? 0) > 0 ? "No payment method: pulls 1 60-minute voucher instead." : "Will fail: no credits and no payment method.";
  }
  if (field) return `Pulls 1 ${label[field]} (${t[field]} left now, ${t[field] - 1} after).`;
  if (!duet && t.autoRepurchasePackage && hasPm) return `Balance is empty, so their auto-repurchase package (${t.autoRepurchasePackage} sessions) is bought and 1 session is used.`;
  return hasPm ? `Balance is empty, so it charges ${charge}.` : "Will fail: no vouchers and no payment method.";
}
function resultLabel(s: SessionRecord): string {
  if (s.status === "payment_failed") return "Failed: " + (s.billingError || "payment failed");
  if (s.billingType === "voucher") return "Paid with a voucher";
  if (s.billingType === "membership") return "Included in Unlimited";
  if (s.billingType === "comp" || s.billingType === "free_assessment") return "No charge";
  return "Charged " + money(s.billedAmountCents || 0);
}

export default async (req: Request) => {
  const admin = getAdminSessionFromRequest(req);
  if (!admin?.email) return json({ error: "Not signed in." }, { status: 401 });
  const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const trainerStore = getStore({ name: "trainers", consistency: "strong" });

  if (req.method === "GET") {
    const { blobs: tb } = await trainerStore.list();
    const trainers = (await Promise.all(tb.map((b) => trainerStore.get(b.key, { type: "json" })))).filter(Boolean) as any[];
    const names: Record<string, string> = {};
    trainers.forEach((t) => { if (t.email) names[t.email] = t.name || t.email; });
    const { blobs } = await store.list();
    const all = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as any[];
    const failed = all.filter((s) => s.status === "payment_failed").sort((a, b) => b.startTime - a.startTime);
    const recent = all.filter((s) => (s.adminLog || []).length || s.adminAdded)
      .sort((a, b) => lastAt(b) - lastAt(a)).slice(0, 25);
    return json({
      failed: failed.map((s) => ({ ...sessionView(s, names), preview: previewFor(trainers, s) })),
      trainers: trainers.filter((t) => t.status === "active").map(trainerView).sort((a, b) => a.name.localeCompare(b.name)),
      recent: recent.map((s) => sessionView(s, names)),
    });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const note = String(body?.note || "").trim().slice(0, 500);
  const action = String(body?.action || "");

  // ---- Failed sessions ----
  if (["retry", "voucher", "charge", "waive"].includes(action)) {
    const record: any = await store.get(String(body?.sessionId || ""), { type: "json" });
    if (!record) return json({ error: "Session not found." }, { status: 404 });
    if (record.status !== "payment_failed") return json({ error: "This session isn't waiting on payment anymore." }, { status: 400 });
    const resultStatus = record.lateCancel ? "canceled" : "completed";
    let updated: any;
    if (action === "waive") {
      if (!note) return json({ error: "Add a note saying why it's waived." }, { status: 400 });
      updated = { ...record, status: resultStatus, billingType: "comp", billedAmountCents: 0, billingError: null };
    } else {
      updated = await adminBillSession(record, action === "retry" ? "auto" : (action as AdminBillMethod), resultStatus);
    }
    if (record.lateCancel) updated.lateCancelPending = false;
    updated.adminLog = [...(record.adminLog || []), { at: Date.now(), by: admin.email, action, note, result: resultLabel(updated) }];
    await store.setJSON(record.id, updated);
    return json({ ok: updated.status !== "payment_failed", result: resultLabel(updated), session: updated });
  }

  // ---- Missed session (not on the calendar) ----
  if (action === "add") {
    const trainerEmail = String(body?.trainerEmail || "").trim().toLowerCase();
    const trainer: any = await trainerStore.get(trainerEmail, { type: "json" });
    if (!trainer) return json({ error: "Pick a trainer." }, { status: 400 });
    const clientName = String(body?.clientName || "").trim().slice(0, 120);
    if (!clientName) return json({ error: "Add the client's name." }, { status: 400 });
    const date = String(body?.date || ""), time = String(body?.time || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return json({ error: "Add the date and start time the session happened." }, { status: 400 });
    const minutes = Number(body?.minutes);
    if (![30, 60, 90].includes(minutes)) return json({ error: "Pick a session length." }, { status: 400 });
    const sessionType = body?.sessionType === "duet" ? "duet" : "standard";
    const method: AdminBillMethod = METHODS.includes(body?.method) ? body.method : "auto";
    
    const startTime = zonedTimeToUtcMs(date, time);
    if (!Number.isFinite(startTime)) return json({ error: "That date or time isn't valid." }, { status: 400 });
    const isFuture = startTime > Date.now();
  if (!isFuture && !note) return json({ error: "Add a note (what happened and how you know the session took place)." }, { status: 400 });
    const endTime = startTime + minutes * 60000;

    const session: any = {
      id: "sess_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10),
      trainerEmail, clientEmail: null, clientName, startTime, endTime, status: "scheduled",
      billingType: null, billedAmountCents: null, billingError: null, seriesId: null, createdAt: Date.now(), sessionType,
    };

    // Same trainer, overlapping time = probably already on the calendar.
    const { blobs } = await store.list();
    const mine = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter((s: any) => s && s.trainerEmail === trainerEmail) as any[];
    const overlap = mine.filter((s) => s.status !== "canceled" && s.startTime < endTime && s.endTime > startTime)
      .map((s) => `${whenLabel(s.startTime)} with ${s.clientName} (${s.status})`);

    const preview = {
      trainer: trainer.name || trainerEmail, clientName, when: whenLabel(startTime), length: lengthLabel(session),
      method, outcome: isFuture ? "Future session. It goes on the trainer's calendar and bills itself automatically after it ends (voucher first, then their payment method)." : previewBill(trainer, session, method), overlap, future: isFuture,
    };
    if (body?.confirm !== true) return json({ ok: true, preview: true, ...preview });

    let billed: any = isFuture ? { ...session } : await adminBillSession(session, method, "completed");
    billed.adminAdded = { at: Date.now(), by: admin.email, note };
    billed.adminLog = [{ at: Date.now(), by: admin.email, action: "add:" + method, note, result: isFuture ? "Scheduled" : resultLabel(billed) }];
    await store.setJSON(billed.id, billed);

    let emailed = false;
    if (body?.notifyTrainer !== false && !isFuture && billed.status !== "payment_failed") {
      emailed = await sendEmail({
        to: [trainerEmail], replyTo: (env("SUPPORT_EMAIL") || ""),
        subject: "A session was added to your " + (env("BUSINESS_NAME") || "our gym") + " account",
        text: [
          `Hi ${String(trainer.name || "").split(" ")[0] || "there"},`, "",
          `We added a session that wasn't on your ${env("BUSINESS_NAME") || "our gym"} calendar:`,
          `${whenLabel(startTime)}, ${lengthLabel(session)}, with ${clientName}.`,
          `Billing: ${resultLabel(billed)}.`, "",
          "You'll see it in your session history in the Trainer Portal. If this doesn't look right, reply to this email.",
          "Please add every session to your calendar so it bills on its own.", "", "" + (env("BUSINESS_NAME") || "our gym") + "",
        ].join("\n"),
      }).catch(() => false);
    }
    return json({ ok: billed.status !== "payment_failed", result: isFuture ? "Scheduled. It will bill itself after it ends." : resultLabel(billed), emailed, session: billed, ...preview });
  }

  return json({ error: "Unknown action." }, { status: 400 });
};

function lastAt(s: any): number {
  const log = s.adminLog || [];
  return log.length ? log[log.length - 1].at : (s.adminAdded?.at || 0);
}
function previewFor(trainers: any[], s: any): { auto: string; voucher: string; charge: string } {
  const t = trainers.find((x) => x.email === s.trainerEmail);
  if (!t) return { auto: "Trainer not found.", voucher: "", charge: "" };
  return { auto: previewBill(t, s, "auto"), voucher: previewBill(t, s, "voucher"), charge: previewBill(t, s, "charge") };
}

export const config: Config = { path: "/api/admin/session-billing" };
