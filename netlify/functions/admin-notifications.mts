import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { NOTIFY_STORE } from "./_lib/notify.mts";
import type { Config } from "@netlify/functions";

// Admin-only. The notification feed (new leads, new members, payments,
// failed payments, cancellations, Reset purchases, intake forms...).
// Every alert emailed by notifyTeam() is also saved here.
// GET            -> { items: [newest 50], unread, seenAt }
// POST {seen:true} -> marks everything read
export default async (req: Request) => {
  const admin = getAdminSessionFromRequest(req);
  if (!admin) return json({ error: "Not signed in." }, { status: 401 });
  const store = getStore({ name: NOTIFY_STORE, consistency: "strong" });
  const meta: any = (await store.get("_meta", { type: "json" })) || {};
  const seenAt = Number(meta.seenAt) || 0;

  if (req.method === "POST") {
    await store.setJSON("_meta", { ...meta, seenAt: Date.now() });
    return json({ ok: true });
  }
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });

  const { blobs } = await store.list({ prefix: "n-" });
  const keys = blobs.map((b: any) => b.key).sort().slice(0, 50);
  const items = (await Promise.all(keys.map((k: string) => store.get(k, { type: "json" })))).filter(Boolean) as any[];
  const unread = items.filter((i) => i.at > seenAt).length;
  return json({ items, unread, seenAt });
};

export const config: Config = { path: "/api/admin/notifications" };
