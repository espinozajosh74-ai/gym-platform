import { getStore } from "@netlify/blobs";
import { verifySession, hashPassword, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Completes a password reset started by trainer-forgot-password.mts. The token
// must be a valid, unexpired "pwreset" token for an active trainer AND still
// match that trainer's current password hash, so a link stops working the moment
// the password is changed (one use only).
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const token = typeof body?.token === "string" ? body.token : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

  if (newPassword.length < 8) {
    return json({ error: "Your new password must be at least 8 characters." }, { status: 400 });
  }

  const payload = verifySession(token);
  const expired = { error: "This reset link is invalid or has expired. Request a new one from the login page." };
  if (!payload || payload.purpose !== "pwreset" || !payload.sub) return json(expired, { status: 400 });

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record = await store.get(payload.sub, { type: "json" });
  if (!record || record.status !== "active" || !record.passwordHash) return json(expired, { status: 400 });
  if (String(record.passwordHash).slice(0, 24) !== payload.pv) return json(expired, { status: 400 });

  record.passwordHash = hashPassword(newPassword);
  record.passwordChangedAt = Date.now();
  await store.setJSON(payload.sub, record);

  return json({ ok: true });
};

export const config: Config = { path: "/api/trainers/reset-password" };
