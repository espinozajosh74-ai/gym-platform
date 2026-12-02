import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

declare const Netlify: any;

// The publishable key is safe to expose client-side by design (that's what
// "publishable" means in Stripe's naming) — serving it from an env var here
// means it never has to be hardcoded into HTML, so rotating it later is a
// one-line Netlify config change, not a code edit.
export default async (req: Request) => {
  const key = env("STRIPE_PUBLISHABLE_KEY");
  if (!key) return json({ error: "Stripe is not configured yet." }, { status: 503 });
  return json({ publishableKey: key });
};

export const config: Config = { path: "/api/billing/config" };
