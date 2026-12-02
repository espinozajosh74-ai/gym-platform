import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Admin-only. Client intake forms.
//   GET                 -> list (name, email, submittedAt, flags, reviewed)
//   GET ?email=x        -> full intake + history for one client
//   POST {email, reviewed:true} -> mark reviewed
export default async (req: Request) => {
  const admin = getAdminSessionFromRequest(req);
  if (!admin?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore({ name: "client-intakes", consistency: "strong" });

  if (req.method === "POST") {
    let b: any;
    try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
    const email = typeof b?.email === "string" ? b.email.toLowerCase() : "";
    const rec: any = email ? await store.get(email, { type: "json" }) : null;
    if (!rec) return json({ error: "Not found." }, { status: 404 });
    rec.reviewed = b.reviewed === true;
    rec.reviewedBy = admin.email;
    rec.reviewedAt = Date.now();
    await store.setJSON(email, rec);
    return json({ ok: true });
  }

  const url = new URL(req.url);
  const email = (url.searchParams.get("email") || "").toLowerCase();
  if (email) {
    const rec: any = await store.get(email, { type: "json" });
    if (!rec) return json({ error: "Not found." }, { status: 404 });
    return json({ intake: rec.latest, history: rec.history || [], reviewed: !!rec.reviewed, reviewedAt: rec.reviewedAt || null });
  }

  const { blobs } = await store.list();
  const intakes = (await Promise.all(blobs.map(async (b) => {
    const rec: any = await store.get(b.key, { type: "json" });
    if (!rec?.latest) return null;
    const l = rec.latest;
    return { name: l.name, email: l.email, submittedAt: l.submittedAt, flags: l.flags || {}, reviewed: !!rec.reviewed, goals: (l.goals || "").slice(0, 140) };
  }))).filter(Boolean) as any[];
  intakes.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
  return json({ intakes });
};

export const config: Config = { path: "/api/admin/intakes" };
