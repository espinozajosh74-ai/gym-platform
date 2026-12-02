import { getStore } from "@netlify/blobs";
import { verifyPassword, signSession, setAdminSessionCookieHeader, json } from "./_lib/auth.mts";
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
  const password = body?.password || "";
  if (!email || !password) return json({ error: "Email and password are required." }, { status: 400 });

  const store = getStore("admins");
  const record = await store.get(email, { type: "json" });

  if (!record || !record.passwordHash || !verifyPassword(password, record.passwordHash)) {
    return json({ error: "Incorrect email or password." }, { status: 401 });
  }

  const token = signSession({ email, role: "admin" });
  return json(
    { ok: true, email: record.email },
    { headers: { "set-cookie": setAdminSessionCookieHeader(token) } }
  );
};

export const config: Config = { path: "/api/admin/login" };
