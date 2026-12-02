import { resolveBillingActor, getPreferredRole } from "./_lib/billing.mts";
import { recordWaiverAcceptance, WAIVER_VERSION } from "./_lib/waiver.mts";
import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// For an ALREADY-SIGNED-IN trainer or client accepting the liability waiver
// from inside their own portal (e.g. Join Training Membership, Join Cold
// Plunge) — the public/guest cold plunge flows record acceptance inline in
// their own endpoints instead, since there's no session to resolve yet at
// that point (see stripe-start-cold-plunge-public.mts and
// cold-plunge-onetime-intent.mts).
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const actor = await resolveBillingActor(req, getPreferredRole(req));
  if (!actor) return json({ error: "Not signed in." }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const context = typeof body?.context === "string" ? body.context : "unspecified";

  const acceptance = await recordWaiverAcceptance(req, actor.email, actor.record.name || actor.email, context);
  return json({ ok: true, waiverVersion: WAIVER_VERSION, acceptedAt: acceptance.acceptedAt });
};

export const config: Config = { path: "/api/waivers/accept" };
