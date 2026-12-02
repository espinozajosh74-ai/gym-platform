import dns from "node:dns/promises";
import { randomBytes } from "node:crypto";
import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore, saveConfig } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

// Custom domain connection check.
//   GET  /api/domain/ping    (public)  returns this install's secret-free fingerprint
//   POST /api/domain/check   (settings) { domain } -> checks DNS, fetches https://domain/api/domain/ping and
//                                      compares the fingerprint. On a match, saves business app domain.
//   POST /api/domain/check   { clear: true } -> goes back to the default address
// The gym adds the domain in its own Netlify dashboard (free); this only verifies it works.
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

async function fingerprint(): Promise<string> {
  const s = tstore("brand");
  let n = await s.get("domain_nonce", { type: "text" }).catch(() => null);
  if (!n) { n = randomBytes(12).toString("hex"); await s.set("domain_nonce", n); }
  return String(n);
}

export default async (req: Request) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname.endsWith("/ping")) return json({ ok: true, id: await fingerprint() }, { headers: { "cache-control": "no-store" } });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const a = await requireAccess(req, "settings");
  if (a instanceof Response) return a;
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (body.clear) { await saveConfig({ appDomain: "" }); return json({ ok: true, cleared: true }); }

  const domain = String(body.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  if (!HOST_RE.test(domain)) return json({ ok: false, reason: "invalid", message: "That doesn't look like a domain. Try something like book.yourgym.com." });
  if (/^\d+\.\d+\.\d+\.\d+$/.test(domain)) return json({ ok: false, reason: "invalid", message: "Use a domain name, not an IP address." });

  const found: { cname: string[]; a: string[] } = { cname: [], a: [] };
  try { found.cname = await dns.resolveCname(domain); } catch { /* none */ }
  try { found.a = await dns.resolve4(domain); } catch { /* none */ }
  if (!found.cname.length && !found.a.length) {
    return json({ ok: false, reason: "dns", dns: found, message: "We can't find that domain yet. DNS changes can take 5 to 60 minutes (sometimes longer). Check the record you added, wait a few minutes, then try again." });
  }

  let theirs = "";
  try {
    const r = await fetch("https://" + domain + "/api/domain/ping", { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
    const d: any = await r.json().catch(() => ({}));
    theirs = String(d?.id || "");
  } catch {
    return json({ ok: false, reason: "tls", dns: found, message: "The domain points somewhere, but the secure connection isn't ready. In Netlify, open Domain management and wait for the certificate to finish (often a few minutes), then try again." });
  }
  if (!theirs || theirs !== (await fingerprint())) {
    return json({ ok: false, reason: "elsewhere", dns: found, message: "That domain is working, but it doesn't open this site yet. Make sure you added it under this site's Domain management in Netlify, and that the DNS record matches the one shown." });
  }
  await saveConfig({ appDomain: domain });
  return json({ ok: true, domain, dns: found, message: "Connected! Your app and emails will now use https://" + domain });
};
export const config: Config = { path: ["/api/domain/ping", "/api/domain/check"] };
