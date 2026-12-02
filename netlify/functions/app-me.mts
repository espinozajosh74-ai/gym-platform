import { getSessionFromRequest, getAdminSessionFromRequest, getClientSessionFromRequest, json } from "./_lib/auth.mts";
import { getStaffSessionFromRequest } from "./_lib/roles.mts";
import type { Config } from "@netlify/functions";

// Tells the app which accounts are signed in on this device (any of: owner/admin, staff, trainer, client).
// Returns only roles and emails; never anything sensitive.
export default async (req: Request) => {
  const roles: { role: string; email: string; staffRole?: string }[] = [];
  const admin = getAdminSessionFromRequest(req);
  if (admin?.email) roles.push({ role: "admin", email: admin.email });
  const staff = getStaffSessionFromRequest(req);
  if (staff?.email) roles.push({ role: "staff", email: staff.email, staffRole: staff.staffRole });
  const trainer = getSessionFromRequest(req);
  if (trainer?.email && !trainer.role) roles.push({ role: "trainer", email: trainer.email });
  const client = getClientSessionFromRequest(req);
  if (client?.email) roles.push({ role: "client", email: client.email });
  return json({ roles }, { headers: { "cache-control": "no-store" } });
};
export const config: Config = { path: "/api/app/me" };
