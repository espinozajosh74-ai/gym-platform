import { tstore, getConfig, type TenantConfig } from "./tenant.mts";
import { SESSIONS_STORE, type SessionRecord } from "./sessions.mts";
import { zonedMs, addDays, ymdIn } from "./time.mts";

// Pay periods + per-trainer payout math.
//   staff_commission: the business pays staff -> pay = commission % of session value + flat per session.
//   facility_fee    (our gym): staff pay the business per session -> shows what each trainer owes / was billed.

export function periodFor(ymd: string, kind: TenantConfig["payroll"]["period"]): { start: string; end: string; label: string } {
  const [y, m, d] = ymd.split("-").map(Number);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (kind === "monthly") { const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(last)}`, label: `${y}-${pad(m)}` }; }
  if (kind === "semi_monthly") {
    if (d <= 15) return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-15`, label: `${y}-${pad(m)} (1st-15th)` };
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start: `${y}-${pad(m)}-16`, end: `${y}-${pad(m)}-${pad(last)}`, label: `${y}-${pad(m)} (16th-end)` };
  }
  // weekly / biweekly anchored to Mondays (biweekly anchored to 2026-01-05)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const monday = addDays(ymd, dow === 0 ? -6 : 1 - dow);
  if (kind === "weekly") return { start: monday, end: addDays(monday, 6), label: `Week of ${monday}` };
  const anchor = Date.UTC(2026, 0, 5), mondayMs = Date.UTC(+monday.slice(0, 4), +monday.slice(5, 7) - 1, +monday.slice(8, 10));
  const weeks = Math.round((mondayMs - anchor) / (7 * 86400000));
  const start = weeks % 2 === 0 ? monday : addDays(monday, -7);
  return { start, end: addDays(start, 13), label: `Pay period ${start} to ${addDays(start, 13)}` };
}

export type PayRate = { trainerEmail: string; commissionPercent: number | null; flatPerSessionCents: number | null };

function listPriceCents(cfg: TenantConfig, s: SessionRecord): number {
  const mins = Math.round((s.endTime - s.startTime) / 60000);
  const svc = cfg.booking.services.filter((x) => x.kind === "pt").sort((a, b) => Math.abs(a.durationMin - mins) - Math.abs(b.durationMin - mins))[0];
  return svc ? svc.priceCents : 0;
}

export async function computePayroll(startYmd: string, endYmd: string) {
  const cfg = await getConfig();
  const tz = cfg.business.timezone;
  const from = zonedMs(startYmd, "00:00", tz), to = zonedMs(addDays(endYmd, 1), "00:00", tz);
  const sStore = tstore(SESSIONS_STORE);
  const { blobs } = await sStore.list();
  const sessions = (await Promise.all(blobs.map((b) => sStore.get(b.key, { type: "json" })))).filter(Boolean) as SessionRecord[];
  const inRange = sessions.filter((s) => s.startTime >= from && s.startTime < to);
  const rStore = tstore("pay-rates");
  const rb = await rStore.list();
  const rates: Record<string, PayRate> = {};
  for (const b of rb.blobs) { const r: any = await rStore.get(b.key, { type: "json" }); if (r) rates[r.trainerEmail] = r; }
  const tStore = tstore("trainers");
  const tb = await tStore.list();
  const names: Record<string, string> = {};
  for (const b of tb.blobs) { const t: any = await tStore.get(b.key, { type: "json" }); if (t?.email) names[t.email] = t.name || t.email; }

  const byTrainer: Record<string, any> = {};
  for (const s of inRange) {
    const row = (byTrainer[s.trainerEmail] ||= { trainerEmail: s.trainerEmail, name: names[s.trainerEmail] || s.trainerEmail, completed: 0, lateCancels: 0, noShows: 0, canceled: 0, grossCents: 0, billedCents: 0, voucherSessions: 0, membershipSessions: 0, failed: 0 });
    const counts = s.status === "completed" || (s.status === "canceled" && s.lateCancel && s.billingType);
    if (s.status === "completed") row.completed++;
    else if (s.status === "canceled" && s.lateCancel) row.lateCancels++;
    else if (s.status === "no_show") row.noShows++;
    else if (s.status === "canceled") row.canceled++;
    else if (s.status === "payment_failed") row.failed++;
    if (counts) {
      row.grossCents += listPriceCents(cfg, s);
      row.billedCents += s.billedAmountCents || 0;
      if (s.billingType === "voucher" || s.billingType === "auto_repurchase") row.voucherSessions++;
      if (s.billingType === "membership") row.membershipSessions++;
    }
  }
  const rows = Object.values(byTrainer).map((r: any) => {
    const rate = rates[r.trainerEmail];
    const pct = rate?.commissionPercent ?? cfg.payroll.defaultCommissionPercent;
    const flat = rate?.flatPerSessionCents ?? cfg.payroll.defaultFlatPerSessionCents;
    const sessionsPaid = r.completed + r.lateCancels;
    const payoutCents = Math.round(r.grossCents * pct / 100) + flat * sessionsPaid;
    return { ...r, sessionsPaid, commissionPercent: pct, flatPerSessionCents: flat, payoutCents, owedToFacilityCents: r.billedCents };
  }).sort((a, b) => b.sessionsPaid - a.sessionsPaid);
  const totals = rows.reduce((t, r) => ({ sessions: t.sessions + r.sessionsPaid, grossCents: t.grossCents + r.grossCents, payoutCents: t.payoutCents + r.payoutCents, billedCents: t.billedCents + r.billedCents }), { sessions: 0, grossCents: 0, payoutCents: 0, billedCents: 0 });
  return { mode: cfg.payroll.mode, period: { start: startYmd, end: endYmd }, rows, totals };
}
