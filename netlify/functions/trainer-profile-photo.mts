import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { MAX_PHOTO_BYTES, PHOTO_SLOTS, canBuildPage, photos, profiles } from "./_lib/trainerProfiles.mts";
import type { Config } from "@netlify/functions";

// Trainer Portal -> My our gym Page photo upload.
// POST { slot: "headshot" | "action-1..3", dataUrl: "data:image/jpeg;base64,..." }  (resized in the browser)
// POST { slot, remove: true } deletes it.
// GET  ?slot=headshot -> the trainer's own (draft) photo, for the form preview.
export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });
  const trainer: any = await getStore({ name: "trainers", consistency: "strong" }).get(session.email, { type: "json" });
  if (!trainer || trainer.status !== "active") return json({ error: "Not signed in." }, { status: 401 });
  const email = String(trainer.email).toLowerCase();
  const profile: any = await profiles().get(email, { type: "json" });
  const store = photos();

  if (req.method === "GET") {
    const slot = new URL(req.url).searchParams.get("slot") || "headshot";
    if (!PHOTO_SLOTS.includes(slot)) return new Response("Not found", { status: 404 });
    const r = await store.getWithMetadata(`${email}/${slot}`, { type: "arrayBuffer" });
    if (!r) return new Response("Not found", { status: 404 });
    return new Response(r.data as ArrayBuffer, { headers: { "content-type": String(r.metadata?.type || "image/jpeg"), "cache-control": "private, no-store" } });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!canBuildPage(trainer, profile)) return json({ error: "Your own page is included with the Unlimited membership." }, { status: 403 });

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const slot = String(body?.slot || "");
  if (!PHOTO_SLOTS.includes(slot)) return json({ error: "Unknown photo slot." }, { status: 400 });
  // Draft photos live under "<email>/<slot>"; the published copies are made on approval,
  // so a new upload never changes a live page until our gym approves it.
  if (body?.remove === true) { await store.delete(`${email}/${slot}`); return json({ ok: true }); }

  const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(body?.dataUrl || ""));
  if (!m) return json({ error: "Upload a JPG, PNG or WebP image." }, { status: 400 });
  const bytes = Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0));
  if (bytes.byteLength > MAX_PHOTO_BYTES) return json({ error: "That photo is too large. Try a smaller one." }, { status: 413 });
  await store.set(`${email}/${slot}`, bytes.buffer, { metadata: { type: m[1], uploadedAt: Date.now() } });
  return json({ ok: true, slot });
};

export const config: Config = { path: "/api/trainers/profile/photo" };
