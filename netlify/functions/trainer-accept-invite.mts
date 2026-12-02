import { getStore } from "@netlify/blobs";
import { hashPassword, signSession, setSessionCookieHeader, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const email = (body?.email || "").trim().toLowerCase();
  const token = (body?.token || "").trim();
  const password = body?.password || "";

  if (!email || !token || !password || password.length < 8) {
    return json({ error: "Missing information, or your password needs to be at least 8 characters." }, { status: 400 });
  }

  const store = getStore("trainers");
  const record = await store.get(email, { type: "json" });

  if (!record || !record.inviteToken || record.inviteToken !== token) {
    return json({ error: "This invite link isn't valid. Ask your admin to send a new one." }, { status: 400 });
  }
  if (record.inviteExpiresAt < Date.now()) {
    return json({ error: "This invite link has expired. Ask your admin to resend it." }, { status: 400 });
  }

  record.passwordHash = hashPassword(password);
  record.status = "active";
  record.inviteToken = null;
  record.inviteExpiresAt = null;
  await store.setJSON(email, record);

  // Auto-sign the trainer in immediately after activation (same session cookie
  // trainer-login.mts issues) so the frontend can send them straight into the
  // mandatory payment-method step without making them log in a second time.
  const token2 = signSession({ email });
  return json(
    { ok: true },
    { headers: { "set-cookie": setSessionCookieHeader(token2) } }
  );
};

export const config: Config = { path: "/api/trainers/accept-invite" };
