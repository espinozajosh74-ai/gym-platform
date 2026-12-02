import { getConfig } from "./_lib/tenant.mts";
import type { Config } from "@netlify/functions";

// Branded install manifest: name, colors and icon come from the gym's settings.
export default async () => {
  const cfg = await getConfig();
  const b = cfg.business;
  const v = (b.logoUrl.split("?v=")[1] || "1").replace(/[^a-z0-9]/gi, "");
  const icons = b.logoUrl.startsWith("/api/brand/icon/")
    ? [{ src: `/api/brand/icon/192.png?v=${v}`, sizes: "192x192", type: "image/png", purpose: "any maskable" }, { src: `/api/brand/icon/512.png?v=${v}`, sizes: "512x512", type: "image/png", purpose: "any maskable" }]
    : b.logoUrl && /^https:\/\//.test(b.logoUrl)
    ? [{ src: b.logoUrl, sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }]
    : [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" }, { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" }];
  return new Response(JSON.stringify({
    name: b.name, short_name: (b.shortName || b.name).slice(0, 12), description: `Book sessions, buy packages and manage your account with ${b.name}.`,
    id: "/app.html", start_url: "/app.html?source=pwa", scope: "/", display: "standalone", orientation: "portrait",
    background_color: b.accentColor || "#0B0E14", theme_color: b.accentColor || "#0B0E14", icons,
    shortcuts: [{ name: "Book", url: "/app.html?tab=book" }, { name: "Shop", url: "/app.html?tab=shop" }, { name: "Account", url: "/app.html?tab=account" }],
  }), { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=300" } });
};
export const config: Config = { path: "/api/app/manifest.webmanifest" };
