import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Admin-only. Adjusts a trainer's voucher (session) balance by a whole number of sessions,
// with a required reason that is written to record.voucherAdjustLog.
//
//   POST { email, delta: -3, reason }                 -> preview, nothing changes
//   POST { email, delta: -3, reason, confirm: true }  -> applies it
export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try { body = await req.json(); } catch { body = {}; }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const delta = Number(body?.delta);
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!email) return json({ error: "A trainer email is required." }, { status: 400 });
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100) return json({ error: "delta must be a non-zero whole number." }, { status: 400 });
  if (!reason) return json({ error: "A reason is required." }, { status: 400 });

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record: any = await store.get(email, { type: "json" });
  if (!record) return json({ error: "No trainer found with that email." }, { status: 404 });

  const before = Number(record.voucherBalance) || 0;
  const after = before + delta;
  if (after < 0) return json({ error: "That would take the balance below zero.", before }, { status: 400 });

  const summary = { trainer: record.name || email, email, before, delta, after, reason };
  if (body?.confirm !== true) return json({ ok: true, preview: true, ...summary });

  record.voucherBalance = after;
  record.voucherAdjustLog = [...(record.voucherAdjustLog || []), { at: Date.now(), by: session.email, delta, before, after, reason }];
  await store.setJSON(email, record);
  return json({ ok: true, applied: true, ...summary });
};

export const config: Config = { path: "/api/admin/trainer-voucher-adjust" };
