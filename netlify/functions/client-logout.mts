import { clearClientSessionCookieHeader, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  return json({ ok: true }, { headers: { "set-cookie": clearClientSessionCookieHeader() } });
};

export const config: Config = { path: "/api/clients/logout" };
