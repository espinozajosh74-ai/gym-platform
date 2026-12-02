import crypto from "node:crypto";
import { hashPassword, json } from "./_lib/auth.mts";
import { tstore } from "./_lib/tenant.mts";
import { hashToken, signStaff, setStaffCookie } from "./_lib/roles.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const email = String(body?.email || "").trim().toLowerCase();
  const token = String(body?.token || "");
  const password = String(body?.password || "");
  if (password.length < 10) return json({ error: "Password must be at least 10 characters." }, { status: 400 });
  const store = tstore("staff");
  const rec: any = await store.get(email, { type: "json" });
  if (!rec || !rec.inviteTokenHash || rec.status === "disabled") return json({ error: "This invite is no longer valid." }, { status: 400 });
  const a = Buffer.from(rec.inviteTokenHash), b = Buffer.from(hashToken(token));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return json({ error: "This invite is no longer valid." }, { status: 400 });
  if (rec.inviteExpires && rec.inviteExpires < Date.now()) return json({ error: "This invite has expired. Ask the owner to send a new one." }, { status: 400 });
  rec.passwordHash = hashPassword(password);
  rec.status = "active";
  rec.inviteTokenHash = null;
  rec.activatedAt = Date.now();
  await store.setJSON(email, rec);
  return json({ ok: true, role: rec.role }, { headers: { "set-cookie": setStaffCookie(signStaff(rec.email, rec.role)) } });
};
export const config: Config = { path: "/api/team/accept-invite" };
