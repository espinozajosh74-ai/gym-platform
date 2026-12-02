import { json } from "./_lib/auth.mts";
import { resolveActor, permissionsFor } from "./_lib/roles.mts";
import { getConfig } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

// Who am I (owner via the admin login, or a staff member) + what may I do.
// Pages use this to show/hide menu items; the server still enforces every call.
export default async (req: Request) => {
  const a = await resolveActor(req);
  if (!a) return json({ error: "Not signed in." }, { status: 401 });
  const cfg = await getConfig();
  return json({
    email: a.email, role: a.role, via: a.via, permissions: permissionsFor(a.role),
    business: { name: cfg.business.name, brandColor: cfg.business.brandColor, logoUrl: cfg.business.logoUrl, timezone: cfg.business.timezone },
    setupComplete: cfg.setupComplete,
  });
};
export const config: Config = { path: "/api/team/me" };
