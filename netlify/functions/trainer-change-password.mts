import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, verifyPassword, hashPassword, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Signed-in trainer changes their own password from inside the portal.
// Requires the current password so a stolen/unattended session can't lock the
// real trainer out.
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

  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

  if (!currentPassword || !newPassword) {
    return json({ error: "Enter your current password and a new password." }, { status: 400 });
  }
  if (newPassword.length < 8) {
    return json({ error: "Your new password must be at least 8 characters." }, { status: 400 });
  }
  if (newPassword === currentPassword) {
    return json({ error: "Your new password must be different from your current one." }, { status: 400 });
  }

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record = await store.get(session.email, { type: "json" });
  if (!record || record.status !== "active" || !record.passwordHash) {
    return json({ error: "Not signed in." }, { status: 401 });
  }
  if (!verifyPassword(currentPassword, record.passwordHash)) {
    return json({ error: "Your current password is incorrect." }, { status: 400 });
  }

  record.passwordHash = hashPassword(newPassword);
  record.passwordChangedAt = Date.now();
  await store.setJSON(session.email, record);

  return json({ ok: true });
};

export const config: Config = { path: "/api/trainers/change-password" };
