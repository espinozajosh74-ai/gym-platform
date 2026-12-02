import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Deletes a trainer account record outright. Intended for cleaning up
// duplicate/stale "invited" records (e.g. after re-inviting someone under a
// corrected email) -- NOT for offboarding an active trainer with real
// session/billing history, since this does not touch or reassign their
// sessions. Refuses to delete an "active" account as a safety rail.
export default async (req: Request) => {
const admin = getAdminSessionFromRequest(req);
if (!admin?.email) return json({ error: "Not signed in." }, { status: 401 });
if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

let body: any;
try {
body = await req.json();
} catch {
return json({ error: "Invalid request." }, { status: 400 });
}

const email = (body?.email || "").trim().toLowerCase();
if (!email || !email.includes("@")) {
return json({ error: "A valid email is required." }, { status: 400 });
}

const store = getStore("trainers");
const existing = await store.get(email, { type: "json" });
if (!existing) return json({ error: "No trainer found with that email." }, { status: 404 });
if (existing.status === "active") {
return json({ error: "Refusing to delete an active trainer account." }, { status: 409 });
}

await store.delete(email);
return json({ ok: true });
};

export const config: Config = { path: "/api/admin/delete-trainer" };
