import { getStore } from "@netlify/blobs";
import { SESSIONS_STORE, SessionRecord } from "./sessions.mts";

export const RECURRING_SERIES_STORE = "recurring-series";

// A "Forever" booking can't create infinite session records up front, so
// under the hood it's really "auto-renewing in ~6-month chunks": creating a
// forever series materializes this many weekly instances immediately, and
// the autocomplete cron (sessions-autocomplete-cron.mts) tops up another
// batch of this size automatically whenever a series starts running low —
// so a trainer with a standing forever booking always sees several months
// of sessions ahead of them without ever having to re-book.
export const FOREVER_BATCH_WEEKS = 26;

// Top up once a series has fewer than this many weeks of future sessions
// left, so there's a healthy buffer and no risk of a gap if a deploy or a
// slow cron run briefly delays a top-up.
export const TOP_UP_THRESHOLD_WEEKS = 8;

export type RecurringSeries = {
  seriesId: string;
  trainerEmail: string;
  clientEmail: string | null;
  clientName: string;
  durationMinutes: number;
  active: boolean; // false once the trainer stops the series — cron skips inactive series, but already-materialized future sessions are left alone (trainer cancels those individually if they don't want them)
  generatedThroughMs: number; // startTime of the last session instance materialized so far
  createdAt: number;
};

function randomSessionId(): string {
  return "sess_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

export function randomSeriesId(): string {
  return "series_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

// Materializes `count` weekly session instances starting at `firstStartMs`
// (inclusive), spaced exactly 7 days apart, all sharing `seriesId`. Used both
// to create a forever series' first batch at creation time (sessions-create.mts)
// and by topUpForeverSeries() below to extend an existing series once it
// starts running low. Returns the startTime of the LAST session created, so
// the caller can save it as the series' new generatedThroughMs watermark.
export async function materializeWeeklyBatch(
  params: {
    trainerEmail: string;
    clientEmail: string | null;
    clientName: string;
    durationMinutes: number;
    seriesId: string;
  },
  firstStartMs: number,
  count: number
): Promise<number> {
  const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  let lastStartMs = firstStartMs;

  for (let i = 0; i < count; i++) {
    const startMs = firstStartMs + i * 7 * 24 * 60 * 60 * 1000;
    const endMs = startMs + params.durationMinutes * 60 * 1000;
    const record: SessionRecord = {
      id: randomSessionId(),
      trainerEmail: params.trainerEmail,
      clientEmail: params.clientEmail,
      clientName: params.clientName,
      startTime: startMs,
      endTime: endMs,
      status: "scheduled",
      billingType: null,
      billedAmountCents: null,
      billingError: null,
      seriesId: params.seriesId,
      createdAt: Date.now(),
    };
    await store.setJSON(record.id, record);
    lastStartMs = startMs;
  }

  return lastStartMs;
}

// Called on every autocomplete-cron run (every 15 minutes). Cheap when
// nothing needs topping up — one Blobs list() plus one get() per series —
// and only writes (a Blobs list() + up to FOREVER_BATCH_WEEKS session
// writes + one series write) for a series that's actually running low,
// which in practice happens roughly once every ~4.5 months per series
// (FOREVER_BATCH_WEEKS − TOP_UP_THRESHOLD_WEEKS = 18 weeks of runway
// between top-ups).
export async function topUpForeverSeries(): Promise<void> {
  const seriesStore = getStore({ name: RECURRING_SERIES_STORE, consistency: "strong" });
  const { blobs } = await seriesStore.list();
  const now = Date.now();
  const thresholdMs = TOP_UP_THRESHOLD_WEEKS * 7 * 24 * 60 * 60 * 1000;

  for (const b of blobs) {
    const series = (await seriesStore.get(b.key, { type: "json" })) as RecurringSeries | null;
    if (!series || !series.active) continue;
    if (series.generatedThroughMs - now >= thresholdMs) continue;

    const nextFirstStartMs = series.generatedThroughMs + 7 * 24 * 60 * 60 * 1000;
    const newThrough = await materializeWeeklyBatch(
      {
        trainerEmail: series.trainerEmail,
        clientEmail: series.clientEmail,
        clientName: series.clientName,
        durationMinutes: series.durationMinutes,
        seriesId: series.seriesId,
      },
      nextFirstStartMs,
      FOREVER_BATCH_WEEKS
    );

    series.generatedThroughMs = newThrough;
    await seriesStore.setJSON(series.seriesId, series);
  }
}
