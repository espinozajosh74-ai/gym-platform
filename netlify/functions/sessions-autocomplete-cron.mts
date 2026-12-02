import { getStore } from "@netlify/blobs";
import { SESSIONS_STORE, completeSessionAndBill, billPendingLateCancel } from "./_lib/sessions.mts";
import { topUpForeverSeries } from "./_lib/recurringSeries.mts";
import type { Config } from "@netlify/functions";

// This is the actual "zero-click" part of zero-click billing: a Netlify
// Scheduled Function that runs every 15 minutes, finds every session whose
// end time (plus a grace period, see AUTO_BILL_GRACE_MS below) has passed
// while it was still "scheduled", and auto-completes + auto-bills it — no
// trainer has to remember to click anything. Runs the exact same billing
// logic as the manual "Mark Complete" button. It also bills held late-cancel
// charges (canceled sessions flagged lateCancelPending) once their end time
// plus grace has passed, and tops up any "Forever" recurring series that's
// started running low on future sessions — see _lib/recurringSeries.mts for
// why a forever booking can't just create infinite sessions up front.

// Grace period after a session's end time before it becomes eligible for
// auto-complete/auto-bill. Gives the trainer a short window to mark a
// client a no-show themselves (no charge) before the cron would otherwise
// bill it as a completed session — avoids billing issues when a client
// no-shows on a trainer.
const AUTO_BILL_GRACE_MS = 5 * 60 * 1000;

export default async () => {
// Strong consistency: this cron reads every session then writes back
// billing results — same read-modify-write consistency need as the rest
// of the sessions/trainers billing path.
const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
const { blobs } = await store.list();
const now = Date.now();

let processed = 0;

for (const b of blobs) {
const record = await store.get(b.key, { type: "json" });
if (!record) continue;
if (record.endTime + AUTO_BILL_GRACE_MS > now) continue;

if (record.status === "scheduled") {
const updated = await completeSessionAndBill(record);
await store.setJSON(record.id, updated);
processed++;
} else if (record.status === "canceled" && record.lateCancel && record.lateCancelPending) {
// Late cancel made before the session ended: the charge was held until now.
const updated = await billPendingLateCancel(record);
await store.setJSON(record.id, updated);
processed++;
}
}

await topUpForeverSeries();

return new Response(JSON.stringify({ processed }), { status: 200, headers: { "content-type": "application/json" } });
};

export const config: Config = { schedule: "*/15 * * * *" };
