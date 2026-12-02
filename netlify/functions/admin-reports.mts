import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { buildReports } from "./_lib/reports.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  const a = await requireAccess(req, "reports");
  if (a instanceof Response) return a;
  const days = Math.max(7, Math.min(365, Number(new URL(req.url).searchParams.get("days")) || 30));
  return json(await buildReports(Date.now(), days));
};
export const config: Config = { path: "/api/admin/reports" };
