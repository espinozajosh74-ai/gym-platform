import { getStore } from "@netlify/blobs";
import { json, hashPassword, signSession, setAdminSessionCookieHeader } from "./_lib/auth.mts";
import { checkLicenseRemote, licenseRequired } from "./_lib/license.mts";
import { saveSecrets } from "./_lib/secrets.mts";
import { saveConfig } from "./_lib/tenant.mts";
import { hasOwner } from "./setup-status.mts";
import type { Config } from "@netlify/functions";

// First-run only: creates the owner (admin) account. Refuses once any admin exists,
// so a stranger can never take over an installed site.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let b: any; try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  if (await hasOwner()) return json({ error: "This site is already set up. Please sign in instead." }, { status: 409 });
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");
  const gym = String(b.gymName || "").trim().slice(0, 80);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Enter a valid email." }, { status: 400 });
  if (password.length < 10) return json({ error: "Use a password of at least 10 characters." }, { status: 400 });
  const site = new URL(req.url).origin;
  if (licenseRequired()) {
    const lic = await checkLicenseRemote(String(b.licenseKey || ""), site);
    if (!lic.ok) return json({ error: lic.error }, { status: 403 });
    await saveSecrets({ LICENSE_KEY: String(b.licenseKey).trim().toUpperCase() });
  }
  await saveSecrets({ SUPPORT_EMAIL: email, ...(gym ? { BUSINESS_NAME: gym } : {}) }); // where website forms and alerts are delivered (template builds)
  await getStore("admins").setJSON(email, { email, passwordHash: hashPassword(password), createdAt: Date.now(), via: "setup" });
  await saveConfig({ business: { ...(gym ? { name: gym, shortName: gym.split(" ")[0] } : {}), supportEmail: email, websiteUrl: site }, setupComplete: false });
  return json({ ok: true }, { headers: { "set-cookie": setAdminSessionCookieHeader(signSession({ email, role: "admin" })) } });
};
export const config: Config = { path: "/api/setup/owner" };
