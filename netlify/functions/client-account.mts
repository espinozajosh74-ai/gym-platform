import { getClientSessionFromRequest, json } from "./_lib/auth.mts";
import { tstore, getConfig } from "./_lib/tenant.mts";
import { getCredits, ledgerFor } from "./_lib/credits.mts";
import { clientCode, referralCodeFor, resolveReferralCode, clientCalendarToken, emailFromCalendarToken, buildClientIcs } from "./_lib/clientTools.mts";
import { getStripe } from "./_lib/stripe.mts";
import type { Config } from "@netlify/functions";

const SLOTS: Record<string, { idField: string; statusField: string; label: string }> = {
  training: { idField: "stripeSubscriptionId", statusField: "membershipStatus", label: "Personal Training Membership" },
  coldPlunge: { idField: "coldPlungeSubscriptionId", statusField: "coldPlungeStatus", label: "Cold Plunge" },
  contrastTherapy: { idField: "contrastTherapySubscriptionId", statusField: "contrastTherapyStatus", label: "Contrast Therapy" },
  smallGroup: { idField: "smallGroupSubscriptionId", statusField: "smallGroupStatus", label: "Longevity Lab" },
  nutrition: { idField: "nutritionSubscriptionId", statusField: "nutritionStatus", label: "Nutrition Coaching" },
};

export default async (req: Request) => {
  const url = new URL(req.url);
  const sub = url.pathname.split("/").pop() || "";

  // Public calendar feed (the secret token in the URL is the credential).
  if (url.pathname.startsWith("/api/clients/calendar/")) {
    const token = sub.replace(/\.ics$/, "");
    const email = await emailFromCalendarToken(token);
    if (!email) return new Response("Not found", { status: 404 });
    return new Response(await buildClientIcs(email), { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300" } });
  }

  const s = getClientSessionFromRequest(req);
  if (!s?.email) return json({ error: "Not signed in." }, { status: 401 });
  const store = tstore("clients");
  const client: any = await store.get(s.email, { type: "json" });
  if (!client || client.status !== "active") return json({ error: "Not signed in." }, { status: 401 });
  const cfg = await getConfig();

  if (req.method === "GET") {
    const token = await clientCalendarToken(client.email);
    const active = Object.entries(SLOTS).filter(([, v]) => client[v.statusField] === "active" || client[v.statusField] === "paused").map(([k, v]) => ({ slot: k, label: v.label, status: client[v.statusField], pausedUntil: client[k + "PausedUntil"] || null }));
    // Offers: gentle, relevant nudges shown on the account page / dashboard banner.
    const credits = await getCredits(client.email);
    const offers: any[] = [];
    if (cfg.booking.clientPays !== "none" && credits <= 1) offers.push({ id: "renew", title: credits === 0 ? "You're out of session credits" : "Only 1 session credit left", body: "Top up so your schedule never has a gap.", cta: "Book or renew", href: "/schedule.html" });
    if (!client.referredBy) offers.push({ id: "referral", title: "Give a friend a session, get one free", body: "Share your code below.", cta: "Get my code", href: "/client-account.html#referral" });
    return json({
      name: client.name, email: client.email, credits, creditLedger: sub === "account" ? (await ledgerFor(client.email, 15)) : [],
      checkInCode: clientCode(client.email), referral: { code: referralCodeFor(client.name, client.email), link: `${cfg.business.websiteUrl}/schedule.html?ref=${encodeURIComponent(referralCodeFor(client.name, client.email))}`, rewardCredits: cfg.referrals.rewardCredits, enabled: cfg.referrals.enabled, referredBy: client.referredBy || null },
      calendarFeed: `${cfg.business.websiteUrl}/api/clients/calendar/${token}.ics`, subscriptions: active, offers,
      household: { head: client.householdHead || null, members: client.householdMembers || [] }, business: { name: cfg.business.name },
    });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (body.action === "claim_referral") {
    if (client.referredBy) return json({ error: "A referral code is already on your account." }, { status: 400 });
    const ref = await resolveReferralCode(String(body.code || ""));
    if (!ref) return json({ error: "That code isn't valid." }, { status: 400 });
    if (ref.email === client.email) return json({ error: "You can't use your own code." }, { status: 400 });
    client.referredBy = ref.email; await store.setJSON(client.email, client);
    return json({ ok: true, message: `Code applied. ${ref.name.split(" ")[0]} will get a free session after your first visit.` });
  }
  if (body.action === "regenerate_calendar") return json({ ok: true, calendarFeed: `${cfg.business.websiteUrl}/api/clients/calendar/${await clientCalendarToken(client.email, true)}.ics` });

  if (body.action === "pause" || body.action === "resume") {
    const slot = SLOTS[String(body.slot)];
    if (!slot) return json({ error: "Unknown membership." }, { status: 400 });
    const subId = client[slot.idField];
    if (!subId) return json({ error: "No active membership found for that." }, { status: 400 });
    const stripe = getStripe();
    if (body.action === "pause") {
      const weeks = Math.max(1, Math.min(12, Math.round(Number(body.weeks) || 4)));
      if (client[slot.statusField] !== "active") return json({ error: "Only active memberships can be paused." }, { status: 400 });
      const resumesAt = Math.floor((Date.now() + weeks * 7 * 86400000) / 1000);
      await stripe.subscriptions.update(subId, { pause_collection: { behavior: "void", resumes_at: resumesAt } } as any);
      client[String(body.slot) + "PausedUntil"] = resumesAt * 1000;
      client[String(body.slot) + "StatusBeforePause"] = client[slot.statusField];
      await store.setJSON(client.email, client);
      return json({ ok: true, message: `Paused for ${weeks} week${weeks === 1 ? "" : "s"}. Billing resumes automatically on ${new Date(resumesAt * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric" })}.` });
    }
    await stripe.subscriptions.update(subId, { pause_collection: "" } as any);
    client[String(body.slot) + "PausedUntil"] = null;
    await store.setJSON(client.email, client);
    return json({ ok: true, message: "Resumed. Your next payment follows your normal billing date." });
  }
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: ["/api/clients/account", "/api/clients/calendar/*"] };
