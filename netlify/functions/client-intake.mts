import { env as env } from "./_lib/secrets.mts";
declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import { getClientSessionFromRequest, json } from "./_lib/auth.mts";
import { notifyTeam } from "./_lib/notify.mts";
import type { Config } from "@netlify/functions";

// Client Portal intake form (one page): goals, PAR-Q+ style health screen,
// injuries, lifestyle and nutrition habits. Completed by the signed-in client,
// stored in the "client-intakes" store, and listed in Admin -> Client Intakes.
// GET -> the client's latest intake (to prefill / show "completed")
// POST -> submit (or update) the intake
//
// Screening flags (computed server-side, shown to admin):
// medicalClearance - any PAR-Q "yes": get physician clearance before training
// dietitianReferral - medical condition that affects eating: refer to an RD;
// PN1 habit coaching only, no medical nutrition therapy.
export const INTAKES_STORE = "client-intakes";

const PARQ_KEYS = ["parqHeart", "parqChestPain", "parqDizziness", "parqBoneJoint", "parqMeds", "parqOtherReason", "parqPregnant"];

function s(v: any, max = 1000) { return typeof v === "string" ? v.trim().slice(0, max) : ""; }
function yn(v: any) { return v === "yes" ? "yes" : v === "no" ? "no" : ""; }

export default async (req: Request) => {
  const session = getClientSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const clients = getStore({ name: "clients", consistency: "strong" });
  const client: any = await clients.get(session.email, { type: "json" });
  if (!client || client.status !== "active") return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore({ name: INTAKES_STORE, consistency: "strong" });

  if (req.method === "GET") {
    const rec: any = await store.get(session.email, { type: "json" });
    return json({ intake: rec?.latest || null, completedAt: rec?.latest?.submittedAt || null, name: client.name, email: client.email });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  const intake: any = {
    name: client.name, email: client.email,
    phone: s(b.phone, 40), birthYear: s(b.birthYear, 4),
    emergencyName: s(b.emergencyName, 120), emergencyPhone: s(b.emergencyPhone, 40),
    goals: s(b.goals, 1500), whyNow: s(b.whyNow, 1000),
    experience: s(b.experience, 40), activityDays: s(b.activityDays, 10),
    injuries: s(b.injuries, 1500), medications: s(b.medications, 1000),
    sleepHours: s(b.sleepHours, 10), stress: s(b.stress, 4),
    mealsPerDay: s(b.mealsPerDay, 10), proteinEachMeal: yn(b.proteinEachMeal),
    vegFruitServings: s(b.vegFruitServings, 10), waterCups: s(b.waterCups, 10),
    alcoholPerWeek: s(b.alcoholPerWeek, 10), dietPattern: s(b.dietPattern, 200),
    allergies: s(b.allergies, 500), nutritionGoal: s(b.nutritionGoal, 1000),
    nutritionMedical: yn(b.nutritionMedical), nutritionMedicalDetails: s(b.nutritionMedicalDetails, 1000),
    consent: b.consent === true,
    submittedAt: Date.now(),
  };
  for (const k of PARQ_KEYS) intake[k] = yn(b[k]);
  intake.parqDetails = s(b.parqDetails, 1500);

  if (!intake.goals || !intake.emergencyName || !intake.emergencyPhone) {
    return json({ error: "Please add your goals and an emergency contact." }, { status: 400 });
  }
  if (PARQ_KEYS.some((k) => !intake[k]) || !intake.nutritionMedical) {
    return json({ error: "Please answer every yes/no health question." }, { status: 400 });
  }
  if (!intake.consent) return json({ error: "Please confirm the acknowledgement at the bottom." }, { status: 400 });

  intake.flags = {
    medicalClearance: PARQ_KEYS.some((k) => intake[k] === "yes"),
    dietitianReferral: intake.nutritionMedical === "yes",
  };

  const existing: any = (await store.get(session.email, { type: "json" })) || {};
  const history = Array.isArray(existing.history) ? existing.history : [];
  if (existing.latest) history.unshift(existing.latest);
  await store.setJSON(session.email, { latest: intake, history: history.slice(0, 10), reviewed: false });

  client.intakeCompletedAt = intake.submittedAt;
  client.intakeFlags = intake.flags;
  await clients.setJSON(session.email, client);

  // Notify the team (recipient list in _lib/notify.mts) without putting
  // health details in the email body.
  const flagText = [intake.flags.medicalClearance && "MEDICAL CLEARANCE RECOMMENDED", intake.flags.dietitianReferral && "DIETITIAN REFERRAL"].filter(Boolean).join(" + ") || "No flags";
  await notifyTeam({
    subject: `Intake completed: ${client.name} (${flagText})`,
    text: `${client.name} (${client.email}) completed their intake form.\n\nScreening: ${flagText}\n\nReview it in Admin -> Client Intakes: ${env("URL") || ""}/admin-intakes.html`,
  });

  return json({ ok: true, completedAt: intake.submittedAt, flags: intake.flags });
};

export const config: Config = { path: "/api/clients/intake" };
