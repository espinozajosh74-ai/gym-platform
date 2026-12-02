declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { signSession, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

// Public endpoint. A trainer who can't log in asks for a password reset link.
// Always answers the same way whether or not the email belongs to a trainer, so
// it can't be used to find out who has an account. The emailed link is a signed,
// 1-hour token that stops working as soon as the password changes (see
// trainer-reset-password.mts), so each link can only be used once.
const RESET_TTL_SECONDS = 60 * 60;
const MIN_RESEND_MS = 60 * 1000;

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const generic = json({ ok: true });
  if (!email || !email.includes("@")) return generic;

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record = await store.get(email, { type: "json" });
  if (!record || record.status !== "active" || !record.passwordHash) return generic;

  if (record.lastResetEmailAt && Date.now() - record.lastResetEmailAt < MIN_RESEND_MS) return generic;

  const apiKey = env("RESEND_API_KEY");
  if (!apiKey) return generic;

  const token = signSession({ sub: email, purpose: "pwreset", pv: String(record.passwordHash).slice(0, 24) }, RESET_TTL_SECONDS);
  const link = `${env("URL") || ""}/trainer-reset-password.html?token=${encodeURIComponent(token)}`;
  const first = (record.name || "").split(" ")[0] || "there";

  const text = [
    `Hi ${first},`,
    "",
    "We got a request to reset the password for your " + (env("BUSINESS_NAME") || "our gym") + " trainer account. Use this link to choose a new password (it works once and expires in 1 hour):",
    "",
    link,
    "",
    "If you didn't ask for this, you can ignore this email. Your password won't change.",
    "",
    "Questions? Reply to this email or call " + (env("BUSINESS_PHONE") || "us") + ".",
    "",
    "" + (env("BUSINESS_NAME") || "our gym") + "",
    "" + (env("BUSINESS_ADDRESS") || "our studio") + "",
    "",
  ].join("\n");

  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " <onboarding@resend.dev>",
        to: [email],
        reply_to: (env("SUPPORT_EMAIL") || ""),
        subject: "Reset your " + (env("BUSINESS_NAME") || "our gym") + " trainer password",
        text,
      }),
    });
    record.lastResetEmailAt = Date.now();
    await store.setJSON(email, record);
  } catch {
    // Same generic answer either way.
  }

  return generic;
};

export const config: Config = { path: "/api/trainers/forgot-password" };
