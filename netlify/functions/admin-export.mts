import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import { RECURRING_SERIES_STORE } from "./_lib/recurringSeries.mts";
import type { Config } from "@netlify/functions";

// Manual backup/export tool for the data sitting in Netlify Blobs (trainers,
// clients, sessions, recurring series). This is not an automated backup
// system — it's an on-demand JSON snapshot an admin can pull down and store
// somewhere safe. The "admins" store (password hashes) is intentionally
// excluded from the export.
const EXPORT_STORES: Record<string, string> = {
  trainers: "trainers",
  clients: "clients",
  sessions: SESSIONS_STORE,
  recurringSeries: RECURRING_SERIES_STORE,
};

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const out: Record<string, any[]> = {};

  for (const [key, storeName] of Object.entries(EXPORT_STORES)) {
    try {
      const store = getStore({ name: storeName, consistency: "strong" });
      const { blobs } = await store.list();
      const records = await Promise.all(
        blobs.map((b) => store.get(b.key, { type: "json" }))
      );
      out[key] = records.filter(Boolean);
    } catch {
      // If a store doesn't exist yet (e.g. no recurring series created),
      // just export an empty array for it rather than failing the whole export.
      out[key] = [];
    }
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    exportedBy: session.email,
    data: out,
  };

  const filename = `gym-backup-${new Date().toISOString().slice(0, 10)}.json`;

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "content-disposition": `attachment; filename="${filename}"`,
    },
  });
};

export const config: Config = { path: "/api/admin/export" };
