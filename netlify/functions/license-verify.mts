import { json } from "./_lib/auth.mts";
import { verifyLicense } from "./_lib/license.mts";
import type { Config } from "@netlify/functions";

// Seller-side endpoint: buyers' setup wizards call this to validate a license key.
export default async (req: Request) => {
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let b: any; try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400, headers: cors }); }
  const r = await verifyLicense(b.key, b.site);
  return json(r.ok ? { ok: true } : { ok: false, error: r.error }, { status: r.ok ? 200 : 403, headers: cors });
};
export const config: Config = { path: "/api/license/verify" };
