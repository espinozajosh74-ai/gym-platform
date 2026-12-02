declare const Netlify: any;

import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

// Public. Tells tracking.js which Meta Pixel to load. The Pixel ID is not a
// secret (it's visible in every page that runs the Pixel). Set META_PIXEL_ID
// in Netlify env to turn the Pixel on; leave it unset to keep it off.
export default async () => {
  const pixelId = (env("META_PIXEL_ID") || "").trim();
  return json({ pixelId: /^\d{5,20}$/.test(pixelId) ? pixelId : null });
};

export const config: Config = { path: "/api/public/tracking-config" };
