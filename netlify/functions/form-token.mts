import { json } from "./_lib/auth.mts";
import { issueFormToken, turnstileConfig } from "./_lib/antispam.mts";
import type { Config } from "@netlify/functions";

// Issues a fresh signed form token (see _lib/antispam.mts) and, once
// Cloudflare Turnstile is configured, the public site key for the widget.
export default async () => {
  const ts = turnstileConfig();
  return json(
    { formToken: issueFormToken(), turnstileSiteKey: ts ? ts.siteKey : null },
    { headers: { "cache-control": "no-store" } }
  );
};

export const config: Config = { path: "/api/public/form-token" };
