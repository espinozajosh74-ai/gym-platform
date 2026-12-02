import { env as env } from "./_lib/secrets.mts";
import { getStore } from "@netlify/blobs";
import { json } from "./_lib/auth.mts";
import { guardForm } from "./_lib/antispam.mts";
import { logLead } from "./_lib/leads.mts";
import { sendEmail } from "./_lib/reset.mts";
import { findBySlug, requests, str } from "./_lib/trainerProfiles.mts";
import type { Config } from "@netlify/functions";

// Public. "Request a session" form on /trainers/<slug>.
// - Independent trainer: the request is delivered to that trainer (their request email, else
//   their account email; reply-to = the visitor) and saved for their Trainer Portal list.
//   our gym also logs the contact in its lead list (source "Independent trainer request",
//   status "Sent to trainer"): log only, no our gym alert email and no our gym text, since the
//   person asked for that trainer. The form tells visitors our gym keeps a copy.
// - Staff (Josh, Manny): an our gym lead -> lead list, team alert and the speed-to-lead
//   text (source "Coach page request" is in quo.mts LEAD_SOURCES).
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  const name = str(body?.name, 120);
  const email = str(body?.email, 160).toLowerCase();
  const phone = str(body?.phone, 40);
  const goal = str(body?.goal, 800);
  const when = str(body?.when, 40);
  const slug = str(body?.slug, 60).toLowerCase();

  const guard = await guardForm(req, body, { form: "trainer-request", contentCheck: { name, email, message: goal } });
  if (!guard.ok) return guard.silent ? json({ ok: true }) : json({ error: guard.error }, { status: guard.status });
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.replace(/\D/g, "").length < 10) {
    return json({ error: "Please enter your name, email and a 10-digit mobile number." }, { status: 400 });
  }

  const found = await findBySlug(slug);
  const p = found?.profile;
  if (!p?.published) return json({ error: "That trainer page isn't available." }, { status: 404 });
  const trainerName = p.published.displayName || "your trainer";
  const first = String(trainerName).split(" ")[0];
  const visitorFirst = name.split(" ")[0];
  const now = Date.now();

  if (p.publishedType === "staff") {
    try {
      await logLead({
        attr: body?._attr, req, source: "Coach page request", status: "New", name, email, phone,
        interest: `Personal training with ${trainerName}`, details: [goal && `Goal: ${goal}`, when && `Best times: ${when}`].filter(Boolean).join(" | "),
        page: `/trainers/${slug}`, receivedAt: now,
      });
    } catch {}
    await sendEmail({
      to: [email], replyTo: (env("SUPPORT_EMAIL") || ""),
      subject: `Thanks for reaching out to ${first} at ${env("BUSINESS_NAME") || "our gym"}`,
      text: [`Hi ${visitorFirst},`, "", `Thanks for your interest in training with ${first}. We'll reach out shortly to find a time that works.`, "", "Questions? Just reply to this email.", "", "" + (env("BUSINESS_NAME") || "our gym") + "", "" + (env("BUSINESS_ADDRESS") || "our studio") + ""].join("\n"),
    });
    return json({ ok: true, message: `Thanks, ${visitorFirst}! We'll reach out shortly to set up a time with ${first}.` });
  }

  // Independent trainer: deliver to them only.
  const trainer: any = await getStore({ name: "trainers", consistency: "strong" }).get(found!.email, { type: "json" });
  const to = p.published.requestEmail || p.draft?.requestEmail || trainer?.email || found!.email;
  await requests().setJSON(`${found!.email}|${now}`, { name, email, phone, goal, when, createdAt: now });
  try {
    await logLead({
      attr: body?._attr, req, source: "Independent trainer request", status: "Sent to trainer", name, email, phone,
      interest: `Training with ${trainerName} (independent trainer)`, referredBy: `Trainer page: ${trainerName}`,
      details: [goal && `Goal: ${goal}`, when && `Best times: ${when}`].filter(Boolean).join(" | "),
      page: `/trainers/${slug}`, receivedAt: now,
    });
  } catch {}
  await sendEmail({
    to: [to], replyTo: email,
    subject: `New session request from your ${env("BUSINESS_NAME") || "our gym"} page: ${name}`,
    text: [
      `Hi ${first},`, "", "Someone requested a session through your page on .", "",
      `Name: ${name}`, `Email: ${email}`, `Phone: ${phone}`, goal ? `Goal: ${goal}` : null, when ? `Best times: ${when}` : null, "",
      "Reply to this email to reach them directly. This request also shows in the Trainer Portal under My " + (env("BUSINESS_NAME") || "our gym") + " Page.",
    ].filter((l) => l !== null).join("\n"),
  });
  await sendEmail({
    to: [email], replyTo: to,
    subject: `Your request was sent to ${first}`,
    text: [`Hi ${visitorFirst},`, "", `Your request went straight to ${trainerName}, an independent personal trainer who trains at ${env("BUSINESS_NAME") || "our gym"}. ${first} will contact you directly.`, "", "" + (env("BUSINESS_NAME") || "our gym") + " keeps a copy of your contact info. To be removed, reply to .", "", "" + (env("BUSINESS_NAME") || "our gym") + "", "" + (env("BUSINESS_ADDRESS") || "our studio") + ""].join("\n"),
  });
  return json({ ok: true, message: `Thanks, ${visitorFirst}! Your request went straight to ${first}, who will contact you directly.` });
};

export const config: Config = { path: "/api/public/trainer-request" };
