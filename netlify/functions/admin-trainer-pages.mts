import { env as env } from "./_lib/secrets.mts";
import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { sendEmail } from "./_lib/reset.mts";
import { PHOTO_SLOTS, STAFF_EMAILS, photos, profiles, requests, trainerTypeFor } from "./_lib/trainerProfiles.mts";
import type { Config } from "@netlify/functions";

// Admin -> Trainer Pages.
// GET  -> every trainer page (draft/submitted/live), its type, and session requests in the last 30 days
// POST { email, action: "approve" }                 -> publish the submitted draft (+ copy its photos) and email the trainer
// POST { email, action: "changes", note }           -> send it back with a note
// POST { email, action: "unpublish" }               -> take the page down
// POST { email, action: "type", type }              -> "staff" | "independent" | "default" (staff list in _lib)
// POST { email, action: "allow", allowed: boolean } -> let an independent trainer build a page without Unlimited
const SITE = "" + (env("URL") || "") + "";
const DAY = 86_400_000;

export default async (req: Request) => {
  if (!getAdminSessionFromRequest(req)) return json({ error: "Not signed in." }, { status: 401 });
  const store = profiles();
  const trainers = getStore({ name: "trainers", consistency: "strong" });

  if (req.method === "GET") {
    const { blobs } = await store.list();
    const out: any[] = [];
    for (const b of blobs) {
      if (b.key.startsWith("slug:")) continue;
      const p: any = await store.get(b.key, { type: "json" });
      if (!p) continue;
      const t: any = await trainers.get(b.key, { type: "json" });
      const { blobs: rq } = await requests().list({ prefix: `${b.key}|` });
      const since = Date.now() - 30 * DAY;
      const recent = rq.filter((r) => Number(r.key.split("|")[1]) >= since).length;
      out.push({
        email: b.key, name: p.draft?.displayName || t?.name || b.key, slug: p.slug, status: p.status,
        pageType: p.pageType || trainerTypeFor(b.key, p), assignedType: trainerTypeFor(b.key, p),
        typeOverride: p.typeOverride || "", adminAllowed: !!p.adminAllowed, live: !!p.published,
        membership: t?.billingExempt ? "Owner (free)" : t?.membershipPlan === "unlimited" && t?.membershipStatus === "active" ? "Unlimited" : "Vouchers",
        insuranceExpires: p.draft?.insuranceExpires || "", submittedAt: p.submittedAt || null, requests30d: recent,
        adminNote: p.adminNote || "",
      });
    }
    // Trainers who haven't started a page yet, so Admin can set their type up front.
    const { blobs: tb } = await trainers.list();
    for (const b of tb) {
      if (out.some((o) => o.email === b.key)) continue;
      const t: any = await trainers.get(b.key, { type: "json" });
      if (!t || t.status !== "active") continue;
      out.push({ email: b.key, name: t.name || b.key, slug: "", status: "not started", pageType: trainerTypeFor(b.key), assignedType: trainerTypeFor(b.key), typeOverride: "", adminAllowed: false, live: false, membership: t.billingExempt ? "Owner (free)" : t.membershipPlan === "unlimited" && t.membershipStatus === "active" ? "Unlimited" : "Vouchers", insuranceExpires: "", submittedAt: null, requests30d: 0, adminNote: "" });
    }
    const rank: Record<string, number> = { submitted: 0, changes: 1, approved: 2, draft: 3, "not started": 4 };
    out.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || String(a.name).localeCompare(String(b.name)));
    return json({ pages: out, staffEmails: STAFF_EMAILS });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  const email = String(body?.email || "").toLowerCase();
  const p: any = (await store.get(email, { type: "json" })) || (body?.action === "type" || body?.action === "allow" ? { email, status: "draft", createdAt: Date.now() } : null);
  if (!p) return json({ error: "No page for that trainer yet." }, { status: 404 });
  const t: any = await trainers.get(email, { type: "json" });
  const first = String(p.draft?.displayName || t?.name || "there").split(" ")[0];

  switch (body?.action) {
    case "approve": {
      if (!p.draft?.displayName || !p.slug) return json({ error: "Nothing to publish yet." }, { status: 400 });
      const ph = photos();
      const published: string[] = [];
      for (const slot of PHOTO_SLOTS) {
        const r = await ph.getWithMetadata(`${email}/${slot}`, { type: "arrayBuffer" });
        if (r) { await ph.set(`pub/${p.slug}/${slot}`, r.data as ArrayBuffer, { metadata: r.metadata }); published.push(slot); }
        else await ph.delete(`pub/${p.slug}/${slot}`);
      }
      const type = p.pageType === "staff" && trainerTypeFor(email, p) === "staff" ? "staff" : "independent";
      Object.assign(p, { published: p.draft, publishedType: type, publishedPhotos: published, publishedAt: Date.now(), status: "approved", adminNote: "" });
      await store.setJSON(email, p);
      await sendEmail({
        to: [email], replyTo: (env("SUPPORT_EMAIL") || ""),
        subject: "Your " + (env("BUSINESS_NAME") || "our gym") + " page is live",
        text: [`Hi ${first},`, "", `Your page is live: ${SITE}/trainers/${p.slug}`, "",
          type === "independent" ? "Session requests from your page go straight to your email and show in the Trainer Portal under My " + (env("BUSINESS_NAME") || "our gym") + " Page. " + (env("BUSINESS_NAME") || "our gym") + " also keeps the contact in its records." : "Session requests from your page come into " + (env("BUSINESS_NAME") || "our gym") + "'s lead list.",
          "", "To make changes, edit your page in the Trainer Portal and submit it again.", "", "" + (env("BUSINESS_NAME") || "our gym") + ""].join("\n"),
      });
      return json({ ok: true, url: `${SITE}/trainers/${p.slug}` });
    }
    case "changes": {
      p.status = "changes"; p.adminNote = String(body?.note || "").trim().slice(0, 600);
      await store.setJSON(email, p);
      await sendEmail({
        to: [email], replyTo: (env("SUPPORT_EMAIL") || ""),
        subject: "Your " + (env("BUSINESS_NAME") || "our gym") + " page: a few changes needed",
        text: [`Hi ${first},`, "", "Thanks for submitting your page. Before it goes live, please update:", "", p.adminNote || "(see the note in the Trainer Portal)", "", "Edit it in the Trainer Portal under My " + (env("BUSINESS_NAME") || "our gym") + " Page and submit it again.", "", "" + (env("BUSINESS_NAME") || "our gym") + ""].join("\n"),
      });
      return json({ ok: true });
    }
    case "unpublish": {
      if (p.slug) for (const slot of PHOTO_SLOTS) await photos().delete(`pub/${p.slug}/${slot}`);
      Object.assign(p, { published: null, publishedPhotos: [], status: p.draft ? "draft" : p.status });
      await store.setJSON(email, p);
      return json({ ok: true });
    }
    case "type": {
      const v = body?.type;
      p.typeOverride = v === "staff" || v === "independent" ? v : "";
      if (trainerTypeFor(email, p) !== "staff") {
        p.pageType = "independent";
        // A live staff page can't stay up once the trainer isn't staff.
        if (p.published && p.publishedType === "staff") p.publishedType = "independent";
      }
      await store.setJSON(email, p);
      return json({ ok: true, assignedType: trainerTypeFor(email, p) });
    }
    case "allow": {
      p.adminAllowed = body?.allowed === true;
      await store.setJSON(email, p);
      return json({ ok: true });
    }
  }
  return json({ error: "Unknown action." }, { status: 400 });
};

export const config: Config = { path: "/api/admin/trainer-pages" };
