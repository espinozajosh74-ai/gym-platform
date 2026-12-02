import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import type { Config } from "@netlify/functions";

// Admin-wide session listing for the Sessions Calendar. Same underlying
// "sessions" blob store as sessions-list.mts (one blob per session,
// trainerEmail on each record) but with NO per-trainer filtering -- an admin
// needs to see every trainer's schedule at once. Optionally narrowed to one
// trainer via ?trainerEmail=. Joins in each trainer's display name so the
// calendar can label a session "Jamie Coleman -- Karli Nopp" instead of just
// an email address.
export default async (req: Request) => {
const admin = getAdminSessionFromRequest(req);
if (!admin?.email) return json({ error: "Not signed in." }, { status: 401 });

const url = new URL(req.url);
const from = Number(url.searchParams.get("from")) || Date.now() - 24 * 60 * 60 * 1000;
const to = Number(url.searchParams.get("to")) || Date.now() + 30 * 24 * 60 * 60 * 1000;
const trainerEmailFilter = url.searchParams.get("trainerEmail") || "";

// Strong consistency, same reasoning as sessions-list.mts: an admin
// checking the calendar right after a trainer adds/cancels a session
// should see the current state, not a stale edge-cached copy.
const store = getStore({ name: SESSIONS_STORE, consistency: "strong" });
const { blobs } = await store.list();
const all = (
await Promise.all(blobs.map(async (b) => store.get(b.key, { type: "json" })))
).filter(Boolean);

const trainerStore = getStore("trainers");
const { blobs: trainerBlobs } = await trainerStore.list();
const nameByEmail: Record<string, string> = {};
await Promise.all(
trainerBlobs.map(async (b) => {
const t = await trainerStore.get(b.key, { type: "json" });
if (t?.email) nameByEmail[t.email] = t.name || t.email;
})
);

const filtered = all
.filter((s: any) => s.startTime >= from && s.startTime <= to)
.filter((s: any) => !trainerEmailFilter || s.trainerEmail === trainerEmailFilter)
.map((s: any) => ({ ...s, trainerName: nameByEmail[s.trainerEmail] || s.trainerEmail }));

filtered.sort((a: any, b: any) => a.startTime - b.startTime);

return json({ sessions: filtered });
};

export const config: Config = { path: "/api/admin/sessions" };
