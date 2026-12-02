import crypto from "node:crypto";
import { getAdminSessionFromRequest, verifySession, signSession, json } from "./auth.mts";
import { tstore } from "./tenant.mts";

// ---------------------------------------------------------------------------
// Roles & permissions (additive: the existing admin login is untouched).
//
//   owner      -> the existing admin login (cookie apollo_admin_session). Full access.
//   manager    -> everything except team/roles, tenant settings and data export.
//   front_desk -> check-in, schedule, clients (view), POS, leads. No money tools.
//   trainer    -> the existing Trainer Portal (separate login), not handled here.
//
// Existing /api/admin/* endpoints stay admin-only. New endpoints call
// requireAccess(req, "permission") which accepts the admin session (as owner)
// OR a staff session whose role grants that permission.
// ---------------------------------------------------------------------------

export type StaffRole = "owner" | "manager" | "front_desk";

export const PERMISSIONS = [
  "dashboard", "schedule", "schedule.edit", "clients", "clients.edit", "checkin", "pos", "pos.refund",
  "leads", "leads.edit", "reports", "payroll", "accounting", "automations", "promos", "billing",
  "team", "settings", "import", "export",
] as const;
export type Permission = typeof PERMISSIONS[number];

const MANAGER_DENY: Permission[] = ["team", "settings", "export"];
const FRONT_DESK_ALLOW: Permission[] = ["dashboard", "schedule", "clients", "checkin", "pos", "leads", "leads.edit"];

export function roleAllows(role: string, perm: Permission): boolean {
  if (role === "owner") return true;
  if (role === "manager") return !MANAGER_DENY.includes(perm);
  if (role === "front_desk") return FRONT_DESK_ALLOW.includes(perm);
  return false;
}

export function permissionsFor(role: string): Permission[] {
  return PERMISSIONS.filter((p) => roleAllows(role, p));
}

export const STAFF_COOKIE = "apollo_staff_session";

export function getStaffSessionFromRequest(req: Request): any | null {
  const cookie = req.headers.get("cookie") || "";
  const m = cookie.match(/apollo_staff_session=([^;]+)/);
  if (!m) return null;
  const p = verifySession(decodeURIComponent(m[1]));
  return p && p.role === "staff" ? p : null;
}
export function setStaffCookie(token: string): string {
  return `${STAFF_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 14}`;
}
export function clearStaffCookie(): string {
  return `${STAFF_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`;
}
export function signStaff(email: string, staffRole: StaffRole): string {
  return signSession({ role: "staff", email, staffRole }, 60 * 60 * 24 * 14);
}

export type Actor = { email: string; role: StaffRole; via: "admin" | "staff" };

// Resolves who is calling. Returns null if nobody valid is signed in.
export async function resolveActor(req: Request): Promise<Actor | null> {
  const admin = getAdminSessionFromRequest(req);
  if (admin?.email) return { email: admin.email, role: "owner", via: "admin" };
  const s = getStaffSessionFromRequest(req);
  if (s?.email) {
    // Re-check the record every request so a disabled/demoted account loses access immediately.
    const rec: any = await tstore("staff").get(String(s.email).toLowerCase(), { type: "json" });
    if (rec && rec.status === "active") return { email: rec.email, role: rec.role as StaffRole, via: "staff" };
  }
  return null;
}

// Use at the top of a handler:
//   const a = await requireAccess(req, "reports"); if (a instanceof Response) return a;
export async function requireAccess(req: Request, perm: Permission): Promise<Actor | Response> {
  const actor = await resolveActor(req);
  if (!actor) return json({ error: "Not signed in." }, { status: 401 });
  if (!roleAllows(actor.role, perm)) return json({ error: "Your role does not have access to this." }, { status: 403 });
  return actor;
}

export function hashToken(t: string): string {
  return crypto.createHash("sha256").update(t).digest("hex");
}
