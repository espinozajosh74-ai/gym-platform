import { verifyPassword, json } from "./_lib/auth.mts";
import { tstore } from "./_lib/tenant.mts";
import { signStaff, setStaffCookie } from "./_lib/roles.mts";
import type { Config } from "@netlify/functions";

// Staff login (manager / front desk). The owner keeps using the existing admin login.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  if (!email || !password) return json({ error: "Email and password are required." }, { status: 400 });
  const rec: any = await tstore("staff").get(email, { type: "json" });
  if (!rec || rec.status !== "active" || !rec.passwordHash || !verifyPassword(password, rec.passwordHash)) {
    return json({ error: "Incorrect email or password." }, { status: 401 });
  }
  return json({ ok: true, name: rec.name, role: rec.role }, { headers: { "set-cookie": setStaffCookie(signStaff(rec.email, rec.role)) } });
};
export const config: Config = { path: "/api/team/login" };
