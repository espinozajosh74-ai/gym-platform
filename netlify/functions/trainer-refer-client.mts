import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { logLead } from "./_lib/leads.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

// Trainer Portal -> Referrals -> "Refer someone to the 6-Week Longevity Reset".
// GET  -> this trainer's Reset referral link + the people they've referred
// POST { name, email, phone, consent } -> saves the referral, adds it to the
//      our gym Website Leads sheet (logLead alerts hello@ + the Admin feed) and
//      emails the referred person a one-time intro with the Reset link.
// No automatic text goes out: the referred person never gave our gym SMS consent
// themselves (they're not in quo.mts LEAD_SOURCES on purpose).
// Reward ($100 facility credit when the referral joins the Reset) is applied by
// hand for now; see claude/Apollo_Referral_Texts.md.
export const CLIENT_REFERRALS_STORE = "client-referrals";
const RESET_URL = "" + (env("URL") || "") + "/";
const REWARD = "$100 credit toward your facility fees";

function slug(s: string): string {
  return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "trainer";
}

export function resetReferralLink(me: { name?: string; email: string }): string {
  const tag = slug(me.name || me.email.split("@")[0]);
  return `${RESET_URL}?utm_source=trainer-referral&utm_medium=referral&utm_campaign=${encodeURIComponent(tag)}`;
}

export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });
  const trainers = getStore({ name: "trainers", consistency: "strong" });
  const me: any = await trainers.get(session.email, { type: "json" });
  if (!me || me.status !== "active") return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore({ name: CLIENT_REFERRALS_STORE, consistency: "strong" });
  const prefix = `${me.email}|`;

  if (req.method === "GET") {
    const { blobs } = await store.list({ prefix });
    const list: any[] = [];
    for (const b of blobs) {
      const r: any = await store.get(b.key, { type: "json" });
      if (r) list.push({ name: r.name, status: r.status || "Referred", createdAt: r.createdAt });
    }
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return json({ link: resetReferralLink(me), reward: REWARD, referrals: list });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const name = String(body?.name || "").trim().slice(0, 120);
  const email = String(body?.email || "").trim().toLowerCase().slice(0, 200);
  const phone = String(body?.phone || "").trim().slice(0, 40);
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.replace(/\D/g, "").length < 10) {
    return json({ error: "Enter their name, a valid email and a 10-digit phone number." }, { status: 400 });
  }
  if (body?.consent !== true) {
    return json({ error: "Please confirm they said it's OK for " + (env("BUSINESS_NAME") || "our gym") + " to reach out." }, { status: 400 });
  }
  if (email === me.email.toLowerCase()) return json({ error: "You can't refer yourself." }, { status: 400 });

  // One referral per person per trainer.
  const key = `${prefix}${email}`;
  if (await store.get(key)) return json({ error: `You've already referred ${name}.` }, { status: 409 });

  const now = Date.now();
  const trainerName = me.name || me.email;
  await store.setJSON(key, { name, email, phone, trainerEmail: me.email, trainerName, status: "Referred", createdAt: now });

  try {
    await logLead({
      source: "Trainer referral: 6-Week Reset", status: "New", name, email, phone,
      interest: "6-Week Longevity Reset ($497)", referredBy: `${trainerName} (${me.email})`,
      details: `Referred by trainer ${trainerName}. Reward if they join the Reset: ${REWARD}.`,
      page: "/trainer-referrals", receivedAt: now, req,
    });
  } catch {
    // lead logging must never block the referral
  }

  const apiKey = env("RESEND_API_KEY");
  const from = env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>";
  if (apiKey) {
    const first = name.split(" ")[0];
    const coachFirst = String(trainerName).split(" ")[0];
    const text = [
      `Hi ${first},`,
      "",
      `${coachFirst} at ${env("BUSINESS_NAME") || "our gym"} thought you'd be a great fit for our 6-Week Longevity Reset, so they passed your name along.`,
      "",
      "It's 18 coached small group sessions (max 5 people), before-and-after longevity testing for strength, balance and stamina, nutrition coaching and a weekly check-in. The New Year cohort starts Monday, January 4.",
      "",
      `See the details and claim a spot here: ${RESET_URL}`,
      "",
      "Questions? Just reply to this email.",
      "",
      "The team",
      "Owner & Head Coach, " + (env("BUSINESS_NAME") || "our gym") + "",
      "" + (env("BUSINESS_ADDRESS") || "our studio") + "",
    ].join("\n");
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [email], reply_to: (env("SUPPORT_EMAIL") || ""), subject: `${coachFirst} thought you'd like this: the 6-Week Longevity Reset`, text }),
    }).catch(() => {});
  }

  return json({ ok: true, name });
};

export const config: Config = { path: "/api/trainers/refer-client" };
