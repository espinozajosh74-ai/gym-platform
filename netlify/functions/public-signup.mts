import { env as env } from "./_lib/secrets.mts";
import { getStore } from "@netlify/blobs";
import { hashPassword, signSession, setClientSessionCookieHeader, json } from "./_lib/auth.mts";
import { guardForm } from "./_lib/antispam.mts";
import { logLead } from "./_lib/leads.mts";
import { recordWaiverAcceptance, WAIVER_VERSION } from "./_lib/waiver.mts";
import type { Config } from "@netlify/functions";

// Self-serve client account creation for the public Cold Plunge signup flow
// (cold-plunge.html -> cold-plunge-join.html). This is the ONE place a
// client account can be created without an admin invite — every other
// client account still goes through client-invite.mts's admin-invite-only
// flow (our gym's front-desk/lead-capture process). Deliberately kept
// narrow: this doesn't touch or change the invite-only model for clients who
// come in through a trainer/front-desk relationship, it just adds a second
// entry point for someone signing themselves up for Cold Plunge online.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const guard = await guardForm(req, body, { form: "public-signup", contentCheck: { name: body?.name } });
  if (!guard.ok) return guard.silent ? json({ ok: true }) : json({ error: guard.error }, { status: guard.status });


  const name = (body?.name || "").trim();
  const email = (body?.email || "").trim().toLowerCase();
  const password = body?.password || "";
  const waiverAccepted = body?.waiverAccepted === true;

  if (!name || !email || !email.includes("@")) {
    return json({ error: "A valid name and email are required." }, { status: 400 });
  }
  if (!password || password.length < 8) {
    return json({ error: "Password must be at least 8 characters." }, { status: 400 });
  }
  if (!waiverAccepted) {
    return json({ error: "You must accept the liability waiver to create an account." }, { status: 400 });
  }

  const store = getStore({ name: "clients", consistency: "strong" });
  const existing = await store.get(email, { type: "json" });
  if (existing && existing.status === "active") {
    return json({ error: "An account already exists for this email. Log in instead." }, { status: 409 });
  }
  if (existing && existing.status === "invited") {
    return json({ error: "" + (env("BUSINESS_NAME") || "our gym") + " already has a pending invite for this email — check for that email, or contact " + (env("BUSINESS_NAME") || "our gym") + "." }, { status: 409 });
  }

  const record = {
    name,
    email,
    status: "active",
    passwordHash: hashPassword(password),
    membershipStatus: "none",
    inviteToken: null,
    inviteExpiresAt: null,
    createdAt: Date.now(),
    signupSource: "public_cold_plunge",
  };
  await store.setJSON(email, record);

  await recordWaiverAcceptance(req, email, name, "public_signup");
await logLead({ attr: body?._attr, req,  source: "Cold Plunge account signup", status: "Account created", name, email, interest: "Cold Plunge Membership", page: "/cold-plunge" });

  const token = signSession({ email, role: "client" });
  return json(
    { ok: true, name, waiverVersion: WAIVER_VERSION },
    { headers: { "set-cookie": setClientSessionCookieHeader(token) } }
  );
};

export const config: Config = { path: "/api/public/signup" };
