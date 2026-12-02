import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE, SessionRecord, SessionType } from "./_lib/sessions.mts";
import { RECURRING_SERIES_STORE, RecurringSeries, FOREVER_BATCH_WEEKS } from "./_lib/recurringSeries.mts";
import type { Config } from "@netlify/functions";

function randomId(): string {
  return "sess_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

// our gym operates exclusively in California, so a trainer entering
// "8/10/2026, 6:00 AM" always means 6:00 AM Pacific — regardless of what
// timezone the Netlify Function itself happens to run in (UTC). Parsing the
// input with `new Date(date + "T" + time)` silently treated it as the
// SERVER's local time instead, which on Netlify's UTC runtime meant every
// session showed up 7-8 hours off (e.g. a 6:00 AM entry displaying as
// 11:00 PM the previous night). This does a "double conversion": guess the
// UTC instant, check what wall-clock time that instant actually is in LA,
// then correct by the difference — which naturally accounts for PST/PDT.
const APOLLO_TIME_ZONE = "America/Los_Angeles";

function zonedTimeToUtcMs(dateStr: string, timeStr: string, timeZone: string): number {
  const [year, month, day] = dateStr.split("-").map(Number);
  const [hour, minute] = timeStr.split(":").map(Number);

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);

  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(new Date(utcGuess))) parts[p.type] = p.value;

  const zonedGuess = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) === 24 ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );

  return utcGuess + (utcGuess - zonedGuess);
}

// Trainer-only. Creates one session, or a weekly series if repeatWeeks > 1.
// Client email is optional — most of a trainer's existing clientele won't
// have a Client Portal login yet, so a session can be logged against just a
// name. If the email DOES match an active client account, that client will
// see the session on their own dashboard too.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  // A trainer can't schedule anything until a payment method is on file, so a
  // session can never end up with nobody to bill. Complimentary/test accounts
  // (billingExempt) are skipped. Strong consistency so a card added a moment
  // ago counts right away.
  const trainerStore = getStore({ name: "trainers", consistency: "strong" });
  const trainer: any = await trainerStore.get(session.email, { type: "json" });
  if (!trainer || trainer.status !== "active") return json({ error: "Not signed in." }, { status: 401 });
  const hasPaymentMethod = !!trainer.stripePaymentMethodId || !!trainer.cardPaymentMethodId || !!trainer.billingExempt;
  if (!hasPaymentMethod) {
    return json(
      {
        error: "Add a payment method before scheduling sessions. Go to Billing, add a card or bank account, then try again.",
        code: "payment_method_required",
      },
      { status: 402 }
    );
  }

  // Billing hold: set automatically by dunning after repeated failed charges,
  // cleared once the balance is collected (or an admin releases it).
  if (trainer.billingHold) {
    return json(
      {
        error: "Scheduling is paused because a payment failed. Update your payment method in Billing (or contact us) and it will turn back on.",
        code: "billing_hold",
      },
      { status: 402 }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const clientName = (body?.clientName || "").trim();
  const clientEmail = (body?.clientEmail || "").trim().toLowerCase() || null;
  const date = body?.date; // "YYYY-MM-DD"
  const startTimeStr = body?.startTime; // "HH:MM" 24h
  const durationMinutes = Number(body?.durationMinutes) || 60;
  // Booking type. "fitness_assessment" = the free ($0) one-time intake
  // assessment for a new client — never billed (see billSession in
  // _lib/sessions.mts). Anything else is a standard PT session.
  const sessionType: SessionType = body?.sessionType === "fitness_assessment" ? "fitness_assessment" : "standard";
  const isAssessment = sessionType === "fitness_assessment";
  // An assessment is a single, one-off session — it can't repeat weekly.
  const repeatWeeksRaw = isAssessment ? 1 : body?.repeatWeeks;
  const isForever = repeatWeeksRaw === "forever";
  // "Forever" can't create infinite records up front (see _lib/recurringSeries.mts
  // for the full explanation) — it materializes the first ~6-month batch
  // (FOREVER_BATCH_WEEKS) right here, then a RecurringSeries record is saved
  // below so the autocomplete cron can keep extending it automatically.
  // Finite repeats stay capped at 12 weeks, same as before.
  const repeatWeeks = isForever ? FOREVER_BATCH_WEEKS : Math.min(Math.max(Number(repeatWeeksRaw) || 1, 1), 12);

  if (!clientName || !date || !startTimeStr) {
    return json({ error: "Client name, date, and start time are required." }, { status: 400 });
  }

  const baseStartMs = zonedTimeToUtcMs(date, startTimeStr, APOLLO_TIME_ZONE);

  if (isNaN(baseStartMs)) {
    return json({ error: "Invalid date or time." }, { status: 400 });
  }

  const store = getStore(SESSIONS_STORE);

  // One free Fitness Assessment per new client. Matched gym-wide by client
  // email when one is given (so a client can't get a second free assessment
  // from a different trainer), otherwise by client name within this
  // trainer's own sessions. Canceled assessments don't count, so a
  // canceled one can be rebooked.
  if (isAssessment) {
    const nameKey = clientName.toLowerCase();
    const { blobs } = await store.list();
    for (const b of blobs) {
      const existing = (await store.get(b.key, { type: "json" })) as SessionRecord | null;
      if (!existing || existing.sessionType !== "fitness_assessment" || existing.status === "canceled") continue;
      const sameClient = clientEmail
        ? existing.clientEmail === clientEmail
        : existing.trainerEmail === session.email && (existing.clientName || "").trim().toLowerCase() === nameKey;
      if (sameClient) {
        return json(
          { error: "This client already has a Fitness Assessment on record — the free assessment is limited to one per new client. Book a regular session instead." },
          { status: 409 }
        );
      }
    }
  }

  const seriesId = repeatWeeks > 1 ? randomId() : null;
  const created: SessionRecord[] = [];

  for (let i = 0; i < repeatWeeks; i++) {
    const startMs = baseStartMs + i * 7 * 24 * 60 * 60 * 1000;
    const endMs = startMs + durationMinutes * 60 * 1000;
    const record: SessionRecord = {
      id: randomId(),
      trainerEmail: session.email,
      clientEmail,
      clientName,
      startTime: startMs,
      endTime: endMs,
      status: "scheduled",
      billingType: null,
      billedAmountCents: null,
      billingError: null,
      seriesId,
      createdAt: Date.now(),
      sessionType,
    };
    await store.setJSON(record.id, record);
    created.push(record);
  }

  // Save the RecurringSeries watermark so the autocomplete cron knows to
  // keep extending this series with another ~6-month batch once it starts
  // running low (see topUpForeverSeries in _lib/recurringSeries.mts).
  if (isForever && created.length > 0 && seriesId) {
    const series: RecurringSeries = {
      seriesId,
      trainerEmail: session.email,
      clientEmail,
      clientName,
      durationMinutes,
      active: true,
      generatedThroughMs: created[created.length - 1].startTime,
      createdAt: Date.now(),
    };
    const seriesStore = getStore({ name: RECURRING_SERIES_STORE, consistency: "strong" });
    await seriesStore.setJSON(series.seriesId, series);
  }

  return json({ ok: true, created: created.length, sessions: created, forever: isForever });
};

export const config: Config = { path: "/api/sessions/create" };
