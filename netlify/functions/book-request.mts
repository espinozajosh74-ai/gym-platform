declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { json } from "./_lib/auth.mts";
import { guardForm } from "./_lib/antispam.mts";
import { logLead } from "./_lib/leads.mts";
import type { Config } from "@netlify/functions";
import { env } from "./_lib/secrets.mts";

// Public endpoint (no auth). Receives Book Now page requests, stores them
// in Netlify Blobs for the front desk to work from, and emails a
// notification via Resend when RESEND_API_KEY is set. Online self
// scheduling is a future upgrade; for now the front desk confirms each
// request manually within one business day.
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const guard = await guardForm(req, body, { form: "book-request", contentCheck: { name: `${body?.firstName || ""} ${body?.lastName || ""}`, message: body?.preferredTime, email: body?.email } });
  if (!guard.ok) return guard.silent ? json({ ok: true }) : json({ error: guard.error }, { status: guard.status });


  const firstName = typeof body?.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body?.lastName === "string" ? body.lastName.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  const interest = typeof body?.interest === "string" ? body.interest.trim() : "";
  const preferredTime = typeof body?.preferredTime === "string" ? body.preferredTime.trim() : ""; const website = typeof body?.website === "string" ? body.website.trim() : ""; if (website) { return json({ ok: true }); }

  if (!firstName || !lastName || !email) {
    return json({ error: "Please fill in your first name, last name, and email." }, { status: 400 });
  }

  const id = String(Date.now()) + "-" + Math.random().toString(36).slice(2, 8);
  const store = getStore("booking-requests");
  await store.setJSON(id, {
    firstName: firstName, lastName: lastName, email: email, phone: phone,
    interest: interest, preferredTime: preferredTime,
    status: "new",
    receivedAt: Date.now(),
  });
await logLead({ attr: body?._attr, req,  source: "Book Now request", status: "New", name: (firstName + " " + lastName).trim(), email: email, phone: phone, interest: interest, details: preferredTime ? "Preferred time: " + preferredTime : "", page: "/book-now" });

  const apiKey = env("RESEND_API_KEY");
  if (apiKey) {
    try {
      const emailText = "Name: " + firstName + " " + lastName + "\nEmail: " + email +
        "\nPhone: " + (phone || "(not provided)") +
        "\nInterested in: " + (interest || "(not specified)") +
        "\nPreferred day/time: " + (preferredTime || "(not specified)");
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: (env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>"),
          to: [(env("SUPPORT_EMAIL") || "")],
          subject: "New booking request from " + firstName + " " + lastName,
          text: emailText,
        }),
      });
    } catch (e) {
      // Request is already saved to Blobs even if email delivery hiccups.
    }
  }

  return json({ ok: true });
};

export const config: Config = { path: "/api/book-request" };
