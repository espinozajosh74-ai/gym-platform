declare const Netlify: any;

import { createHash } from "node:crypto";
import { env } from "./secrets.mts";

// Meta Conversions API (server-side events). Sends the same Lead /
// InitiateCheckout / Purchase events the browser Pixel sends, with the same
// event_id, so Meta de-duplicates them and still counts conversions that ad
// blockers or iOS privacy settings hide from the Pixel.
//
// Env (Netlify):
//   META_PIXEL_ID          - dataset / Pixel ID (also used by tracking.js)
//   META_CAPI_TOKEN        - Conversions API access token (secret)
//   META_TEST_EVENT_CODE   - optional, only while testing in Events Manager
//   META_GRAPH_VERSION     - optional, defaults to v24.0
// Missing ID or token = silent no-op.

export type MetaEvent = {
  eventName: "Lead" | "InitiateCheckout" | "Purchase" | string;
  eventId?: string;
  email?: string;
  phone?: string;
  firstName?: string;
  value?: number;
  contentName?: string;
  attr?: any;      // _attr from tracking.js (fbp, fbc, url, ...)
  req?: Request;   // for IP + user agent
};

function sha(v: string) {
  return createHash("sha256").update(v.trim().toLowerCase()).digest("hex");
}

export function metaConfigured(): boolean {
  return !!(env("META_PIXEL_ID") && env("META_CAPI_TOKEN"));
}

export async function sendMetaEvent(e: MetaEvent): Promise<void> {
  const pixelId = (env("META_PIXEL_ID") || "").trim();
  const token = (env("META_CAPI_TOKEN") || "").trim();
  if (!pixelId || !token) return;
  const version = env("META_GRAPH_VERSION") || "v24.0";
  const testCode = env("META_TEST_EVENT_CODE");
  const attr = e.attr && typeof e.attr === "object" ? e.attr : {};

  const user: any = {};
  if (e.email) user.em = [sha(e.email)];
  const digits = (e.phone || "").replace(/\D/g, "");
  if (digits) user.ph = [sha(digits.length === 10 ? "1" + digits : digits)];
  if (e.firstName) user.fn = [sha(e.firstName.split(" ")[0])];
  if (typeof attr.fbp === "string" && attr.fbp) user.fbp = attr.fbp.slice(0, 200);
  if (typeof attr.fbc === "string" && attr.fbc) user.fbc = attr.fbc.slice(0, 300);
  const ip = e.req?.headers.get("x-nf-client-connection-ip") || e.req?.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (ip) user.client_ip_address = ip;
  const ua = e.req?.headers.get("user-agent");
  if (ua) user.client_user_agent = ua;

  const custom: any = {};
  if (typeof e.value === "number" && e.value > 0) { custom.value = e.value; custom.currency = "USD"; }
  if (e.contentName) custom.content_name = e.contentName;

  const payload: any = {
    data: [{
      event_name: e.eventName,
      event_time: Math.floor(Date.now() / 1000),
      ...(e.eventId ? { event_id: String(e.eventId).slice(0, 100) } : {}),
      action_source: "website",
      event_source_url: typeof attr.url === "string" ? attr.url.slice(0, 500) : "" + (env("URL") || "") + "/",
      user_data: user,
      custom_data: custom,
    }],
  };
  if (testCode) payload.test_event_code = testCode;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`https://graph.facebook.com/${version}/${pixelId}/events?access_token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) console.error("Meta CAPI error:", res.status, (await res.text()).slice(0, 300));
  } catch (err) {
    console.error("Meta CAPI failed:", err);
  } finally {
    clearTimeout(timer);
  }
}
