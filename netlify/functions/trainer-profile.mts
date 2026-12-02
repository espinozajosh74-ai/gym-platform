import { env as env } from "./_lib/secrets.mts";
import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { notifyTeam } from "./_lib/notify.mts";
import {
  PHOTO_SLOTS, SPECIALTIES, canBuildPage, cleanProfileInput, ensureSlug, missingForSubmit,
  photos, profiles, requests, trainerTypeFor, type TrainerType,
} from "./_lib/trainerProfiles.mts";
import type { Config } from "@netlify/functions";

// Trainer Portal -> My our gym Page.
// GET  -> { allowedTypes, pageType, canBuild, status, slug, draft, photos, requests, specialties }
// POST { action: "save" | "submit", pageType, ...fields } -> saves the draft; "submit" sends it to our gym for review.
// The page-type toggle only offers "staff" to trainers our gym has marked as staff.
async function me(req: Request) {
  const session = getSessionFromRequest(req);
  if (!session?.email) return null;
  const t: any = await getStore({ name: "trainers", consistency: "strong" }).get(session.email, { type: "json" });
  return t && t.status === "active" ? t : null;
}

export default async (req: Request) => {
  const trainer = await me(req);
  if (!trainer) return json({ error: "Not signed in." }, { status: 401 });
  const email = String(trainer.email).toLowerCase();
  const store = profiles();
  const profile: any = (await store.get(email, { type: "json" })) || { email, status: "draft", createdAt: Date.now() };

  const assigned = trainerTypeFor(email, profile);
  const allowedTypes: TrainerType[] = assigned === "staff" ? ["staff", "independent"] : ["independent"];
  const pageType: TrainerType = allowedTypes.includes(profile.pageType) ? profile.pageType : assigned;
  const canBuild = canBuildPage(trainer, profile);

  if (req.method === "GET") {
    const ph = photos();
    const have: string[] = [];
    for (const slot of PHOTO_SLOTS) if (await ph.getMetadata(`${email}/${slot}`)) have.push(slot);
    let reqList: any[] = [];
    if (pageType === "independent") {
      const { blobs } = await requests().list({ prefix: `${email}|` });
      for (const b of blobs.slice(-50)) {
        const r: any = await requests().get(b.key, { type: "json" });
        if (r) reqList.push({ name: r.name, email: r.email, phone: r.phone, goal: r.goal, when: r.when, createdAt: r.createdAt });
      }
      reqList.sort((a, b) => b.createdAt - a.createdAt);
    }
    return json({
      name: trainer.name || "", allowedTypes, pageType, canBuild,
      status: profile.status || "draft", adminNote: profile.status === "changes" ? profile.adminNote || "" : "",
      slug: profile.slug || "", live: !!profile.published, draft: profile.draft || {}, photos: have,
      requests: reqList, specialties: SPECIALTIES,
    });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!canBuild) return json({ error: "Your own page is included with the Unlimited membership. Upgrade in Vouchers & Plans to build it." }, { status: 403 });

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const wantType: TrainerType = allowedTypes.includes(body?.pageType) ? body.pageType : allowedTypes[0];
  const draft = cleanProfileInput(body, wantType);

  const next: any = { ...profile, email, pageType: wantType, draft, updatedAt: Date.now() };
  next.slug = await ensureSlug(email, draft.displayName || trainer.name, profile.slug);

  if (body?.action === "submit") {
    const hasHeadshot = !!(await photos().getMetadata(`${email}/headshot`));
    const missing = missingForSubmit(draft, wantType, hasHeadshot);
    if (missing.length) return json({ error: `Add these before submitting: ${missing.join(", ")}.`, missing }, { status: 400 });
    next.status = "submitted";
    next.submittedAt = Date.now();
    await store.setJSON(email, next);
    await notifyTeam({
      subject: `[${env("BUSINESS_NAME") || "our gym"}] Trainer page submitted for review: ${draft.displayName}`,
      text: [
        `${draft.displayName} (${email}) submitted their ${wantType === "staff" ? "staff coach" : "independent trainer"} page for review.`,
        "",
        "Review and approve it in Admin -> Trainer Pages: " + (env("URL") || "") + "/admin-trainer-pages.html",
      ].join("\n"),
    }).catch(() => false);
    return json({ ok: true, status: "submitted", slug: next.slug });
  }

  if (next.status === "approved" || next.status === "changes") next.status = next.published ? next.status : "draft";
  await store.setJSON(email, next);
  return json({ ok: true, status: next.status, slug: next.slug });
};

export const config: Config = { path: "/api/trainers/profile" };
