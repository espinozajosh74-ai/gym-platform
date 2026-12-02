import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore("trainers");
  const { blobs } = await store.list();
  const trainers = (
    await Promise.all(
      blobs.map(async (b) => {
        const record = await store.get(b.key, { type: "json" });
        if (!record) return null;
        return {
          name: record.name,
          email: record.email,
          status: record.status,
          voucherBalance: record.voucherBalance ?? 0,
          createdAt: record.createdAt,
        };
      })
    )
  ).filter(Boolean);

  trainers.sort((a: any, b: any) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

  return json({ trainers });
};

export const config: Config = { path: "/api/admin/trainers" };
