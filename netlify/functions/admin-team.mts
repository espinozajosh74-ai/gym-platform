import crypto from "node:crypto";
import { json } from "./_lib/auth.mts";
import { tstore, getConfig, siteUrl } from "./_lib/tenant.mts";
import { requireAccess, hashToken, permissionsFor } from "./_lib/roles.mts";
import { sendEmail } from "./_lib/mailer.mts";
import type { Config } from "@netlify/functions";

// Owner-only team management: invite managers / front desk, change role, disable.
// (The owner login itself is the existing admin login and is never listed here.)
const ROLES = ["manager", "front_desk"];

function view(r: any) {
  return { email: r.email, name: r.name, role: r.role, status: r.status, invitedAt: r.invitedAt, activatedAt: r.activatedAt || null, permissions: permissionsFor(r.role) };
}

export default async (req: Request) => {
  const a = await requireAccess(req, "team");
  if (a instanceof Response) return a;
  const store = tstore("staff");

  if (req.method === "GET") {
    const { blobs } = await store.list();
    const rows = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean).map(view);
    return json({ staff: rows, roles: ROLES.map((r) => ({ role: r, permissions: permissionsFor(r) })) });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const email = String(body?.email || "").trim().toLowerCase();
  if (!email.includes("@")) return json({ error: "A valid email is required." }, { status: 400 });

  if (body.action === "invite" || body.action === "resend") {
    const role = String(body.role || "");
    let rec: any = await store.get(email, { type: "json" });
    if (body.action === "invite" && rec) return json({ error: "That person is already on the team." }, { status: 409 });
    if (body.action === "invite" && !ROLES.includes(role)) return json({ error: "Role must be manager or front_desk." }, { status: 400 });
    if (body.action === "resend" && !rec) return json({ error: "No such team member." }, { status: 404 });
    const token = crypto.randomBytes(24).toString("base64url");
    rec = rec || { email, name: String(body.name || email.split("@")[0]).slice(0, 80), role, status: "invited", invitedAt: Date.now(), invitedBy: a.email };
    rec.inviteTokenHash = hashToken(token);
    rec.inviteExpires = Date.now() + 7 * 24 * 3600 * 1000;
    if (rec.status !== "active") rec.status = "invited";
    await store.setJSON(email, rec);
    const cfg = await getConfig();
    const link = `${siteUrl(cfg)}/staff-setup.html?email=${encodeURIComponent(email)}&token=${token}`;
    const sent = await sendEmail({ to: email, transactional: true, kind: "staff_invite", subject: `You're invited to ${cfg.business.name}'s team portal`,
      text: `Hi ${rec.name},\n\nYou've been added to ${cfg.business.name} as ${rec.role.replace("_", " ")}. Set your password here (link good for 7 days):\n${link}\n\nSign in any time at ${siteUrl(cfg)}/staff-login.html` });
    // The link is returned so the owner can also copy/paste it if email isn't configured.
    return json({ ok: true, staff: view(rec), inviteLink: link, emailed: sent.ok });
  }

  const rec: any = await store.get(email, { type: "json" });
  if (!rec) return json({ error: "No such team member." }, { status: 404 });
  if (body.action === "setRole") {
    if (!ROLES.includes(String(body.role))) return json({ error: "Role must be manager or front_desk." }, { status: 400 });
    rec.role = body.role;
  } else if (body.action === "disable") rec.status = "disabled";
  else if (body.action === "enable") rec.status = rec.passwordHash ? "active" : "invited";
  else if (body.action === "remove") { await store.delete(email); return json({ ok: true, removed: true }); }
  else return json({ error: "Unknown action." }, { status: 400 });
  await store.setJSON(email, rec);
  return json({ ok: true, staff: view(rec) });
};
export const config: Config = { path: "/api/admin/team" };
