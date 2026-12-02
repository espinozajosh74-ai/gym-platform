import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE, completeSessionAndBill, cancelSessionAndBill } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Trainer-only. Handles the three manual actions a trainer takes on a
// session: Mark Complete (triggers billing — voucher deduction or overage
// charge, via the same helper the auto-complete cron uses), Cancel (free if
// canceled 30+ minutes before the session starts; otherwise a late cancel that
// is billed the same as a completed session once the session's end time has
// passed — see cancelSessionAndBill), and No-Show (never
// bills). Marking a "payment_failed" session complete again is how a trainer
// retries billing after fixing a payment method — there's no separate retry
// endpoint.
export default async (req: Request) => {
if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

const session = getSessionFromRequest(req);
if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

let body: any;
try {
body = await req.json();
} catch {
return json({ error: "Invalid request." }, { status: 400 });
}

const sessionId = body?.sessionId;
const targetStatus = body?.status;
if (!sessionId || !["completed", "canceled", "no_show"].includes(targetStatus)) {
return json({ error: "Invalid request." }, { status: 400 });
}

// Strong consistency: this is a read-modify-write on the session record
// (status transition + billing fields), same reasoning as billSession's
// trainer-store read.
const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
const record = await store.get(sessionId, { type: "json" });
if (!record || record.trainerEmail !== session.email) {
return json({ error: "Session not found." }, { status: 404 });
}
if (record.status === "completed") {
return json({ error: "This session is already completed." }, { status: 400 });
}
// A canceled session is final. Without this, canceling (or completing) an
// already late-canceled session would bill it a second time.
if (record.status === "canceled") {
return json({ error: "This session is already canceled." }, { status: 400 });
}

let updated = record;
if (targetStatus === "completed") {
updated = await completeSessionAndBill(record);
} else if (targetStatus === "canceled") {
updated = await cancelSessionAndBill(record);
} else {
updated = { ...record, status: targetStatus, billingError: null };
}

await store.setJSON(sessionId, updated);
return json({ ok: true, session: updated });
};

export const config: Config = { path: "/api/sessions/update-status" };
