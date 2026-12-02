import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore("admins");
  const record = await store.get(session.email, { type: "json" });
  if (!record) return json({ error: "Not signed in." }, { status: 401 });

  return json({ email: record.email });
};

export const config: Config = { path: "/api/admin/me" };
