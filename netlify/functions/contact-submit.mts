declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { json } from "./_lib/auth.mts";
import { guardForm } from "./_lib/antispam.mts";
import { logLead } from "./_lib/leads.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

// Public endpoint (no auth). Receives Contact page form submissions,
// stores them in Netlify Blobs so nothing is ever lost even if email
// delivery is not configured yet, and emails a notification via Resend
// when RESEND_API_KEY is set.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const guard = await guardForm(req, body, { form: "contact", contentCheck: { name: body?.name, message: body?.message, email: body?.email } });
  if (!guard.ok) return guard.silent ? json({ ok: true }) : json({ error: guard.error }, { status: guard.status });

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const message = typeof body?.message === "string" ? body.message.trim() : ""; const website = typeof body?.website === "string" ? body.website.trim() : ""; if (website) { return json({ ok: true }); }

  if (!name || !email || !message) {
    return json({ error: "Please fill in your name, email, and message." }, { status: 400 });
  }

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const store = getStore("contact-submissions");
  await store.setJSON(id, { name, email, message, receivedAt: Date.now() });
  await logLead({ attr: body?._attr, req, source: "Contact form", status: "New", name, email, details: message, page: "/contact" });

  const apiKey = env("RESEND_API_KEY");
  if (apiKey) {
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: (env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>"),
          to: [(env("SUPPORT_EMAIL") || "")],
          subject: `New contact form message from ${name}`,
          text: `Name: ${name}\nEmail: ${email}\n\nMessage:\n${message}`,
        }),
      });
    } catch {
      // Submission is already saved to Blobs even if email delivery hiccups.
    }
  }

  // Speed-to-lead: instant confirmation to the person who wrote in, so they
  // hear from our gym within seconds (a coach follows up personally).
  if (apiKey && email.includes("@")) {
    const first = name.split(" ")[0];
    const isKids = /^our gym Foundations/i.test(message);
    const text = [
      `Hi ${first},`,
      "",
      "Thanks for reaching out to " + (env("BUSINESS_NAME") || "our gym") + ". We got your message, and a coach will get back to you within one business day (usually much sooner).",
      "",
      ...(isKids
        ? ["We'll send you the class schedule, pricing and open spots for the next block."]
        : [
          ]),
      "",
      "Questions? Just reply to this email or call/text " + (env("BUSINESS_PHONE") || "us") + ".",
      "",
      "Josh and the " + (env("BUSINESS_NAME") || "our gym") + " team",
      "" + (env("BUSINESS_ADDRESS") || "our studio") + "",
      "",
    ].join("\n");
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: (env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>"),
          to: [email],
          reply_to: (env("SUPPORT_EMAIL") || ""),
          subject: isKids ? "Your request" : "Thanks for reaching out to " + (env("BUSINESS_NAME") || "our gym") + "",
          text,
        }),
      });
    } catch {}
  }

  return json({ ok: true });
};

export const config: Config = { path: "/api/contact-submit" };
