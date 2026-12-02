import { tstore, getConfig } from "./tenant.mts";
import { activityByClient } from "./activity.mts";
import { SESSIONS_STORE } from "./sessions.mts";
import { allBookings, allOfferings } from "./booking.mts";
import { allCards, summarize } from "./pipeline.mts";
import { zonedMs, addDays, ymdIn, dowOf, hmToMin } from "./time.mts";

const DAY = 86400000;

async function readAll(name: string): Promise<any[]> {
  const s = tstore(name);
  const { blobs } = await s.list();
  return (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
}

// Retention / churn / revenue-per-client / class fill / trainer utilization / lead conversion.
export async function buildReports(now = Date.now(), days = 30) {
  const cfg = await getConfig();
  const tz = cfg.business.timezone;
  const clients = (await readAll("clients")).filter((c) => c.status === "active");
  const act = await activityByClient(tz, now);
  const cutoff = now - days * DAY, prevCut = now - 2 * days * DAY;

  // Activity windows need per-visit dates, so rebuild from sessions+bookings for the two windows.
  const sessions: any[] = await readAll(SESSIONS_STORE);
  const bookings = await allBookings();
  const visits: { email: string; at: number }[] = [];
  for (const s of sessions) if (s.status === "completed" && s.clientEmail) visits.push({ email: s.clientEmail.toLowerCase(), at: s.startTime });
  for (const b of bookings) if (["completed", "checked_in", "late_canceled"].includes(b.status) || (b.status === "booked" && b.endTime < now)) visits.push({ email: b.clientEmail, at: b.startTime });
  const inWin = (from: number, to: number) => new Set(visits.filter((v) => v.at >= from && v.at < to).map((v) => v.email));
  const cur = inWin(cutoff, now), prev = inWin(prevCut, cutoff);
  const retained = [...prev].filter((e) => cur.has(e)).length;
  const churned = [...prev].filter((e) => !cur.has(e)).length;
  const newlyActive = [...cur].filter((e) => !prev.has(e)).length;

  // Cohort retention by signup month (did they train in the last `days` days?)
  const cohorts: Record<string, { size: number; active: number }> = {};
  for (const c of clients) {
    const m = ymdIn(c.createdAt || now, tz).slice(0, 7);
    const co = (cohorts[m] ||= { size: 0, active: 0 });
    co.size++; if (cur.has(String(c.email).toLowerCase())) co.active++;
  }

  // Revenue (what we can see locally): POS + client booking payments + trainer-billed session charges.
  const sales = (await readAll("pos-sales")).filter((s) => s.status === "paid" && s.at >= cutoff);
  const posCents = sales.reduce((s, r) => s + (r.chargedCents || 0), 0);
  const bookingCents = bookings.filter((b) => b.createdAt >= cutoff).reduce((s, b) => s + (b.paidCents || 0), 0);
  const sessionCents = sessions.filter((s) => s.startTime >= cutoff && s.startTime <= now).reduce((s, r) => s + (r.billedAmountCents || 0), 0);
  const revenueCents = posCents + bookingCents + sessionCents;
  const activeClients = cur.size;

  // Class fill rate (last N days): booked / capacity per occurrence that already happened.
  const offerings = await allOfferings();
  const capByOffering = Object.fromEntries(offerings.map((o) => [o.id, o.capacity]));
  const occ: Record<string, { cap: number; taken: number; label: string }> = {};
  for (const b of bookings) {
    if (!b.occKey || b.startTime < cutoff || b.startTime > now || b.status === "canceled") continue;
    const o = (occ[b.occKey] ||= { cap: capByOffering[b.offeringId || ""] || 1, taken: 0, label: b.serviceName });
    o.taken++;
  }
  const occs = Object.values(occ);
  const fillRate = occs.length ? occs.reduce((s, o) => s + Math.min(1, o.taken / o.cap), 0) / occs.length : null;
  const byService: Record<string, { classes: number; fill: number }> = {};
  for (const o of occs) { const x = (byService[o.label] ||= { classes: 0, fill: 0 }); x.classes++; x.fill += Math.min(1, o.taken / o.cap); }

  // Trainer utilization: booked hours / available hours (availability windows) in window.
  const avail = await readAll("availability");
  const trainers = await readAll("trainers");
  const names = Object.fromEntries(trainers.map((t) => [t.email, t.name || t.email]));
  const util: any[] = [];
  const startYmd = ymdIn(cutoff, tz);
  for (const a of avail) {
    let availMin = 0;
    for (let i = 0; i < days; i++) { const d = addDays(startYmd, i); for (const w of a.windows || []) if (w.dow === dowOf(d)) availMin += hmToMin(w.end) - hmToMin(w.start); }
    const bookedMin = sessions.filter((s) => s.trainerEmail === a.trainerEmail && s.startTime >= cutoff && s.startTime <= now && ["completed", "scheduled"].includes(s.status)).reduce((s, r) => s + (r.endTime - r.startTime) / 60000, 0);
    util.push({ trainerEmail: a.trainerEmail, name: names[a.trainerEmail] || a.trainerEmail, availableHours: Math.round(availMin / 6) / 10, bookedHours: Math.round(bookedMin / 6) / 10, utilization: availMin ? Math.min(1, bookedMin / availMin) : null });
  }
  const sessionsByTrainer: Record<string, number> = {};
  for (const s of sessions) if (s.status === "completed" && s.startTime >= cutoff && s.startTime <= now) sessionsByTrainer[s.trainerEmail] = (sessionsByTrainer[s.trainerEmail] || 0) + 1;

  const pipeline = summarize(await allCards(), cfg.pipeline.stages, now);
  const noShows = bookings.filter((b) => b.status === "no_show" && b.startTime >= cutoff).length + sessions.filter((s) => s.status === "no_show" && s.startTime >= cutoff).length;
  const lateCancels = bookings.filter((b) => b.status === "late_canceled" && b.startTime >= cutoff).length + sessions.filter((s) => s.lateCancel && s.startTime >= cutoff).length;

  return {
    windowDays: days,
    clients: { total: clients.length, active: activeClients, newlyActive, retained, churned, retentionRate: prev.size ? retained / prev.size : null, churnRate: prev.size ? churned / prev.size : null },
    revenue: { totalCents: revenueCents, posCents, bookingCents, sessionCents, perActiveClientCents: activeClients ? Math.round(revenueCents / activeClients) : 0 },
    classes: { occurrences: occs.length, fillRate, byService: Object.entries(byService).map(([name, v]) => ({ name, classes: v.classes, fillRate: v.fill / v.classes })) },
    trainers: { utilization: util.sort((a, b) => (b.utilization ?? -1) - (a.utilization ?? -1)), sessionsByTrainer: Object.entries(sessionsByTrainer).map(([email, n]) => ({ email, name: names[email] || email, sessions: n })).sort((a, b) => b.sessions - a.sessions) },
    attendance: { noShows, lateCancels },
    cohorts: Object.entries(cohorts).sort().slice(-12).map(([month, v]) => ({ month, size: v.size, active: v.active, rate: v.size ? v.active / v.size : 0 })),
    leads: pipeline,
  };
}
