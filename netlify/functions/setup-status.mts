import { getStore } from "@netlify/blobs";
import { json } from "./_lib/auth.mts";
import { getConfig } from "./_lib/tenant.mts";
import { licenseRequired } from "./_lib/license.mts";
import { secretStatus, refreshSecrets } from "./_lib/secrets.mts";
import { getAdminSessionFromRequest } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export async function hasOwner(): Promise<boolean> {
  try { const { blobs } = await getStore("admins").list(); return blobs.length > 0; } catch { return true; } // on error, assume owner exists (fail safe)
}

// Public + minimal: tells /setup which step to show. Never returns secrets.
export default async (req: Request) => {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  await refreshSecrets();
  const [owner, cfg] = await Promise.all([hasOwner(), getConfig()]);
  const isAdmin = !!getAdminSessionFromRequest(req);
  return json({
    needsOwner: !owner,
    licenseRequired: licenseRequired(),
    setupComplete: cfg.setupComplete,
    signedIn: isAdmin,
    ...(isAdmin ? { siteMode: cfg.siteMode, stripe: !!secretStatus().STRIPE_SECRET_KEY && !!secretStatus().STRIPE_WEBHOOK_SECRET, email: !!secretStatus().RESEND_API_KEY } : {}),
  });
};
export const config: Config = { path: "/api/setup/status" };
