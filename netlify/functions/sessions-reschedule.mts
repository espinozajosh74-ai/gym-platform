import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE, LATE_CANCEL_WINDOW_MS } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Trainer-only. Moves ONE still-scheduled session to a new start time, keeping
// its length. Used by drag-and-drop on the Schedule calendar and the
// "Reschedule" button. No billing happens here, so it can't be used to dodge the
// late-cancel rule: a session that starts in under 30 minutes is locked in
// (it has to be canceled, which bills, or completed). Only this occurrence
// moves; the rest of a weekly series stays where it is.
const MAX_AHEAD_MS = 400 * 24 * 60 * 60 * 1000;

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const auth = getSessionFromRequest(req);
  if (!auth?.email) return json({ error: "Not signed in." }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const sessionId = body?.sessionId;
  const newStart = Number(body?.startTime);
  if (!sessionId || !Number.isFinite(newStart)) return json({ error: "Invalid request." }, { status: 400 });

  const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
  const record = await store.get(sessionId, { type: "json" });
  if (!record || record.trainerEmail !== auth.email) return json({ error: "Session not found." }, { status: 404 });

  if (record.status !== "scheduled") {
    return json({ error: "Only scheduled sessions can be moved." }, { status: 400 });
  }
  const now = Date.now();
  if (record.startTime - now < LATE_CANCEL_WINDOW_MS) {
    return json(
      { error: "This session starts in under 30 minutes, so it can't be moved. Cancel it (late cancels are billed) or let it run." },
      { status: 400 }
    );
  }
  if (newStart < now + LATE_CANCEL_WINDOW_MS) {
    return json({ error: "Pick a new time at least 30 minutes from now." }, { status: 400 });
  }
  if (newStart > now + MAX_AHEAD_MS) return json({ error: "That date is too far out." }, { status: 400 });

  const duration = record.endTime - record.startTime;
  const snapped = Math.round(newStart / 60000) * 60000;
  if (snapped === record.startTime) return json({ ok: true, session: record, unchanged: true });

  const updated = {
    ...record,
    startTime: snapped,
    endTime: snapped + duration,
    rescheduledFromStart: record.rescheduledFromStart ?? record.startTime,
    rescheduledAt: now,
  };
  await store.setJSON(sessionId, updated);
  return json({ ok: true, session: updated });
};

export const config: Config = { path: "/api/sessions/reschedule" };
