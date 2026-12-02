import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore("clients");
  const { blobs } = await store.list();
  const clients = (
    await Promise.all(
      blobs.map(async (b) => {
        const record = await store.get(b.key, { type: "json" });
        if (!record) return null;
        return {
          name: record.name,
          email: record.email,
          status: record.status,
          membershipStatus: record.membershipStatus ?? "none",
          createdAt: record.createdAt,
        };
      })
    )
  ).filter(Boolean);

  clients.sort((a: any, b: any) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

  return json({ clients });
};

export const config: Config = { path: "/api/admin/clients" };
