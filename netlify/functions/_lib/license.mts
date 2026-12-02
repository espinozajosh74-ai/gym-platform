import crypto from "node:crypto";
import { getStripe } from "./stripe.mts";
import { tstore } from "./tenant.mts";
import { sendEmail } from "./mailer.mts";
import dist from "../../../distribution.json";

// ---------------------------------------------------------------------------
// Licensing (no-cost). SELLER side: a Stripe Payment Link whose Product has
// metadata  apollo_license=1  issues a key on checkout.session.completed and
// emails it. BUYER side: setup asks for the key and verifies it against the
// seller's server (distribution.json -> licenseServer). Each key binds to the
// first site that uses it. This is a soft gate by design (the code runs on the
// buyer's own site); it keeps honest buyers honest and gives you a customer list.
// ---------------------------------------------------------------------------

export type LicenseRecord = { key: string; email: string; createdAt: number; status: "active" | "canceled"; site?: string; stripeCustomer?: string; sessionId: string };

export const licenseRequired = (): boolean => !!(dist as any).licenseRequired;
export const licenseServer = (): string => String((dist as any).licenseServer || "").replace(/\/$/, "");

const makeKey = () => "GYM-" + crypto.randomBytes(10).toString("hex").toUpperCase().match(/.{1,5}/g)!.join("-");

export async function maybeIssueLicense(session: any): Promise<string | null> {
  if (!session || session.payment_status === "unpaid") return null;
  const store = tstore("licenses");
  const seen: any = await store.get("session:" + session.id, { type: "json" });
  if (seen) return seen.key;
  let isLicense = false;
  try {
    const items = await getStripe().checkout.sessions.listLineItems(session.id, { expand: ["data.price.product"], limit: 10 });
    isLicense = items.data.some((li: any) => li.price?.product?.metadata?.apollo_license === "1");
  } catch (e) { console.error("license line items failed:", e); return null; }
  if (!isLicense) return null;
  const email = String(session.customer_details?.email || session.customer_email || "").toLowerCase();
  const key = makeKey();
  const rec: LicenseRecord = { key, email, createdAt: Date.now(), status: "active", stripeCustomer: session.customer || undefined, sessionId: session.id };
  await store.setJSON("key:" + key, rec);
  await store.setJSON("session:" + session.id, { key });
  if (email) {
    await sendEmail({ to: email, transactional: true, kind: "license", subject: "Your license key", text:
      `Thanks for your purchase!\n\nYour license key: ${key}\n\nNext steps:\n1. Click the Deploy button in your install guide.\n2. Open your new site and go to /setup.\n3. Enter this key and follow the steps.\n\nReply to this email if you get stuck.` });
  }
  return key;
}

export async function verifyLicense(key: string, site: string): Promise<{ ok: boolean; error?: string }> {
  key = String(key || "").trim().toUpperCase();
  if (!/^GYM-[A-Z0-9-]{10,40}$/.test(key)) return { ok: false, error: "That doesn't look like a license key." };
  const store = tstore("licenses");
  const rec: LicenseRecord | null = (await store.get("key:" + key, { type: "json" })) as any;
  if (!rec) return { ok: false, error: "License key not found." };
  if (rec.status !== "active") return { ok: false, error: "This license is no longer active." };
  site = String(site || "").toLowerCase().replace(/\/$/, "");
  if (rec.site && site && rec.site !== site) return { ok: false, error: "This key is already used on another site. Contact support to move it." };
  if (!rec.site && site) await store.setJSON("key:" + key, { ...rec, site });
  return { ok: true };
}

// Buyer side: ask the seller's server. Fails closed when required.
export async function checkLicenseRemote(key: string, site: string): Promise<{ ok: boolean; error?: string }> {
  if (!licenseRequired()) return { ok: true };
  const server = licenseServer();
  if (!server) return { ok: false, error: "License server not configured." };
  try {
    const r = await fetch(server + "/api/license/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, site }) });
    const d: any = await r.json().catch(() => ({}));
    return r.ok && d.ok ? { ok: true } : { ok: false, error: d.error || "License check failed." };
  } catch { return { ok: false, error: "Couldn't reach the license server. Try again in a minute." }; }
}
