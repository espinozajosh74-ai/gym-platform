import Stripe from "stripe";
import { json, getAdminSessionFromRequest } from "./_lib/auth.mts";
import { saveSecrets, secretStatus, refreshSecrets } from "./_lib/secrets.mts";
import type { Config } from "@netlify/functions";

// Owner-only. Saves integration keys entered in the wizard and, for Stripe, tests the key
// and creates the webhook endpoint automatically (so nobody has to open the Stripe dashboard).
const WEBHOOK_EVENTS = [
  "setup_intent.succeeded", "invoice.payment_failed", "invoice.payment_succeeded", "payment_intent.succeeded",
  "customer.subscription.updated", "customer.subscription.deleted", "checkout.session.completed",
] as any[];

export default async (req: Request) => {
  if (!getAdminSessionFromRequest(req)) return json({ error: "Not authorized." }, { status: 401 });
  await refreshSecrets();
  if (req.method === "GET") return json({ status: secretStatus() });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let b: any; try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const origin = new URL(req.url).origin;

  if (b.action === "stripe") {
    const sk = String(b.secretKey || "").trim(), pk = String(b.publishableKey || "").trim();
    if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(sk)) return json({ error: "That doesn't look like a Stripe secret key (starts with sk_ or rk_)." }, { status: 400 });
    if (!/^pk_(test|live)_[A-Za-z0-9]+$/.test(pk)) return json({ error: "That doesn't look like a Stripe publishable key (starts with pk_)." }, { status: 400 });
    if (sk.split("_")[1] !== pk.split("_")[1]) return json({ error: "One key is test mode and the other is live mode. Use two from the same mode." }, { status: 400 });
    const stripe = new Stripe(sk, { apiVersion: "2024-06-20" });
    try { await stripe.balance.retrieve(); } catch (e: any) { return json({ error: "Stripe rejected that key: " + (e?.message || "unknown error") }, { status: 400 }); }
    const url = origin + "/api/webhooks/stripe";
    let secret = "";
    try {
      const existing = await stripe.webhookEndpoints.list({ limit: 100 });
      for (const w of existing.data) if (w.url === url) await stripe.webhookEndpoints.del(w.id); // replace stale copy; its secret is unrecoverable
      const created = await stripe.webhookEndpoints.create({ url, enabled_events: WEBHOOK_EVENTS, description: "Gym software (auto-created by setup)" });
      secret = created.secret || "";
    } catch (e: any) { return json({ error: "Key works, but creating the webhook failed: " + (e?.message || "unknown error") }, { status: 502 }); }
    await saveSecrets({ STRIPE_SECRET_KEY: sk, STRIPE_PUBLISHABLE_KEY: pk, STRIPE_WEBHOOK_SECRET: secret });
    return json({ ok: true, mode: sk.split("_")[1], webhook: url });
  }
  if (b.action === "email") {
    const key = String(b.resendKey || "").trim(), from = String(b.from || "").trim();
    if (key && !/^re_[A-Za-z0-9_]+$/.test(key)) return json({ error: "That doesn't look like a Resend key (starts with re_)." }, { status: 400 });
    await saveSecrets({ RESEND_API_KEY: key, ...(from ? { RESEND_FROM: from } : {}) });
    return json({ ok: true });
  }
  if (b.action === "sms") {
    await saveSecrets({ QUO_API_KEY: String(b.quoKey || ""), QUO_PHONE_NUMBER_ID: String(b.quoPhoneId || "") });
    return json({ ok: true });
  }
  return json({ error: "Unknown action." }, { status: 400 });
};
export const config: Config = { path: "/api/setup/connect" };
