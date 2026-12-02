import { getStore } from "@netlify/blobs";
import { verifyPassword, signSession, setSessionCookieHeader, json } from "./_lib/auth.mts";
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

  // Strong consistency: right after a password change, reset or invite acceptance the
  // default (eventual) read can return the OLD record, so a correct new password was
  // rejected as "Incorrect email or password."
  const store = getStore({ name: "trainers", consistency: "strong" });
  const record: any = await store.get(email, { type: "json" });

  if (!record || record.status !== "active" || !record.passwordHash || !verifyPassword(password, record.passwordHash)) {
    return json({ error: "Incorrect email or password." }, { status: 401 });
  }

  const token = signSession({ email });
  return json(
    { ok: true, name: record.name },
    { headers: { "set-cookie": setSessionCookieHeader(token) } }
  );
};

export const config: Config = { path: "/api/trainers/login" };
