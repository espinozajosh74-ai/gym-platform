import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { tstore, saveConfig } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

// White-label app icons. The setup wizard / Branding page renders the gym's logo into
// square PNGs in the browser (so no image libraries are needed here) and uploads them.
//   POST /api/brand/upload   (settings access)  { icons: { "180": dataUrl, "192": dataUrl, "512": dataUrl } }
//   GET  /api/brand/icon/512.png   (public)     serves the stored icon; 404 until the gym uploads one
const SIZES = ["180", "192", "512"];
const MAX_B64 = 450_000; // ~330 KB per PNG, plenty for a 512px icon

export default async (req: Request) => {
  const url = new URL(req.url);
  const store = tstore("brand");

  if (req.method === "GET") {
    const m = url.pathname.match(/\/api\/brand\/icon\/(\d+)\.png$/);
    if (!m || !SIZES.includes(m[1])) return new Response("Not found", { status: 404 });
    const b64 = await store.get("icon" + m[1], { type: "text" }).catch(() => null);
    if (!b64) return new Response("Not found", { status: 404 });
    return new Response(Buffer.from(String(b64), "base64"), { headers: { "content-type": "image/png", "cache-control": "public, max-age=300" } });
  }

  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const a = await requireAccess(req, "settings");
  if (a instanceof Response) return a;
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const icons = body?.icons || {};
  const clean: Record<string, string> = {};
  for (const s of SIZES) {
    const d = String(icons[s] || "");
    const m = d.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return json({ error: "Icon " + s + " must be a PNG." }, { status: 400 });
    if (m[1].length > MAX_B64) return json({ error: "Icon image is too large. Try a simpler logo." }, { status: 400 });
    // PNG signature check (89 50 4E 47 -> "iVBORw0K" in base64)
    if (!m[1].startsWith("iVBORw0K")) return json({ error: "Icon " + s + " is not a valid PNG." }, { status: 400 });
    clean[s] = m[1];
  }
  for (const s of SIZES) await store.set("icon" + s, clean[s]);
  const cfg = await saveConfig({ business: { logoUrl: "/api/brand/icon/512.png?v=" + Date.now().toString(36) } });
  return json({ ok: true, logoUrl: cfg.business.logoUrl });
};
export const config: Config = { path: ["/api/brand/upload", "/api/brand/icon/:file"] };
