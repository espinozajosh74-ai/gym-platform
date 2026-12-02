import { WAIVER_VERSION, WAIVER_TITLE, WAIVER_TEXT } from "./_lib/waiver.mts";
import { json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Serves the current waiver text so every checkout page (public or portal)
// renders the SAME copy from one source of truth (_lib/waiver.mts) instead
// of each page hardcoding its own copy that could drift out of sync.
export default async () => {
  return json({ version: WAIVER_VERSION, title: WAIVER_TITLE, text: WAIVER_TEXT });
};

export const config: Config = { path: "/api/waivers/text" };
