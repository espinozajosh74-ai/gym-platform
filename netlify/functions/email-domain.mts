import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { env, saveSecrets, refreshSecrets } from "./_lib/secrets.mts";
import { getConfig } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

// "Send email from your own address" via the gym's own Resend account (free tier allows one domain).
// Without a verified domain, Resend only delivers to the account owner, so clients would never get receipts.
//   POST { action: "start", domain }  -> creates the domain in Resend, returns the DNS records to add
//   POST { action: "check" }          -> re-checks; when verified, saves the From address
//   POST { action: "status" }         -> current state, no changes
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const LOCAL_RE = /^[a-z0-9._-]{1,40}$/;

async function resend(path: string, key: string, init?: RequestInit) {
  const r = await fetch("https://api.resend.com" + path, { ...init, headers: { authorization: "Bearer " + key, "content-type": "application/json", ...(init?.headers || {}) }, signal: AbortSignal.timeout(10000) });
  const d: any = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, d };
}
const shape = (d: any) => ({ id: d.id, name: d.name, status: d.status, records: (d.records || []).map((x: any) => ({ record: x.record, type: x.type, name: x.name, value: x.value, priority: x.priority ?? null, status: x.status })) });

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const a = await requireAccess(req, "settings");
  if (a instanceof Response) return a;
  await refreshSecrets();
  const key = env("RESEND_API_KEY");
  if (!key) return json({ ok: false, message: "Add your Resend API key first (previous step), then come back here." });
  let b: any; try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const saved = env("EMAIL_DOMAIN_ID");

  if (b.action === "start") {
    const domain = String(b.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    const local = String(b.localPart || "hello").trim().toLowerCase();
    if (!HOST_RE.test(domain)) return json({ ok: false, message: "That doesn't look like a domain. Try yourgym.com." });
    if (!LOCAL_RE.test(local)) return json({ ok: false, message: "Use letters and numbers for the first part, like hello or info." });
    let r = await resend("/domains", key, { method: "POST", body: JSON.stringify({ name: domain }) });
    if (!r.ok) {
      // already exists in this Resend account? reuse it
      const list = await resend("/domains", key);
      const found = (list.d?.data || []).find((x: any) => x.name === domain);
      if (!found) return json({ ok: false, message: r.d?.message || "Resend couldn't add that domain. Check that your Resend plan allows another domain." });
      r = await resend("/domains/" + found.id, key);
    }
    await saveSecrets({ EMAIL_DOMAIN_ID: r.d.id, EMAIL_FROM_LOCAL: local });
    return json({ ok: true, domain: shape(r.d), from: `${local}@${domain}` });
  }

  if (!saved) return json({ ok: false, message: "No email domain added yet." });
  if (b.action === "check") await resend("/domains/" + saved + "/verify", key, { method: "POST" });
  const r = await resend("/domains/" + saved, key);
  if (!r.ok) return json({ ok: false, message: "Couldn't read the domain from Resend." });
  const dom = shape(r.d);
  if (dom.status === "verified") {
    const cfg = await getConfig();
    const local = env("EMAIL_FROM_LOCAL") || "hello";
    const from = `${cfg.business.name} <${local}@${dom.name}>`;
    await saveSecrets({ RESEND_FROM: from });
    return json({ ok: true, verified: true, domain: dom, from, message: "Verified. Emails now come from " + local + "@" + dom.name + "." });
  }
  return json({ ok: true, verified: false, domain: dom, message: "Not verified yet. DNS changes can take a few minutes to an hour. Press Check again soon." });
};
export const config: Config = { path: "/api/email/domain" };
