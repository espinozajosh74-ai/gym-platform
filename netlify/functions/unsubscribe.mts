import { tstore } from "./_lib/tenant.mts";
import { unsubToken } from "./_lib/mailer.mts";
import type { Config } from "@netlify/functions";

// One-click unsubscribe for marketing / automation email. Link is HMAC-signed so
// nobody can unsubscribe someone else.
export default async (req: Request) => {
  const u = new URL(req.url);
  const email = (u.searchParams.get("e") || "").trim().toLowerCase();
  const t = u.searchParams.get("t") || "";
  const ok = !!email && t === unsubToken(email);
  if (ok) await tstore("unsubscribes").setJSON(email, { email, at: Date.now() });
  const body = ok
    ? "<h2>You're unsubscribed.</h2><p>You won't get marketing emails from us anymore. Receipts and account notices will still arrive.</p>"
    : "<h2>That link isn't valid.</h2><p>Reply to any of our emails and we'll remove you by hand.</p>";
  return new Response(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="font-family:system-ui;max-width:480px;margin:15vh auto;padding:0 20px">${body}</body>`,
    { status: ok ? 200 : 400, headers: { "content-type": "text/html; charset=utf-8" } });
};
export const config: Config = { path: "/api/unsubscribe" };
