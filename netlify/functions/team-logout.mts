import { json } from "./_lib/auth.mts";
import { clearStaffCookie } from "./_lib/roles.mts";
import type { Config } from "@netlify/functions";

export default async () => json({ ok: true }, { headers: { "set-cookie": clearStaffCookie() } });
export const config: Config = { path: "/api/team/logout" };
