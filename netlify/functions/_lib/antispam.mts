import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";
import { env } from "./secrets.mts";

declare const Netlify: any;

// Bot / AI form-spam protection shared by every public form endpoint.
//
// Layers (all server-side, so a bot can't skip them by ignoring the page):
//   1. Honeypot: hidden "website" field must be empty (already on every form).
//   2. Signed form token: issued by /api/public/form-token when a real browser
//      loads the page. Must be present, untampered, at least MIN_FILL_MS old
//      (bots submit instantly) and under MAX_AGE_MS. One-time use.
//   3. Cloudflare Turnstile (invisible captcha): enforced automatically once
//      TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set in Netlify.
//   4. Rate limit: max RATE_LIMIT submissions per IP per form per 10 minutes.
//   5. Content filter (lead forms only): gibberish names/messages, cold
//      sales pitches (virtual assistants, SEO, "reply YES/STOP"), link spam.
//
// Spam that fails the content filter gets a fake "ok" so spammers don't learn
// what tripped it; it is saved to the "spam-log" store for review instead of
// reaching the inbox or the leads sheet.

const MIN_FILL_MS = 3000;
const MAX_AGE_MS = 1000 * 60 * 60 * 3;
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 1000 * 60 * 10;

function secret(): string {
  const s = env("SESSION_SECRET");
  if (!s) throw new Error("SESSION_SECRET is not configured.");
  return s;
}

export function turnstileConfig() {
  const siteKey = env("TURNSTILE_SITE_KEY");
  const secretKey = env("TURNSTILE_SECRET_KEY");
  return siteKey && secretKey ? { siteKey, secretKey } : null;
}

export function issueFormToken(): string {
  const payload = `${Date.now()}.${crypto.randomBytes(9).toString("base64url")}`;
  const sig = crypto.createHmac("sha256", secret()).update("form:" + payload).digest("base64url");
  return `${payload}.${sig}`;
}

function clientIp(req: Request): string {
  return (
    req.headers.get("x-nf-client-connection-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}

type Result = { ok: true } | { ok: false; status: number; error: string; silent?: boolean; reason: string };

const SPAM_PHRASES = [
  "virtual assistant", "virtual assistants", "trained va", "vetted va", "reply yes", "reply \"yes\"",
  "stop to opt out", "reply stop", "opt out", "seo", "backlink", "guest post", "rank your website",
  "first page of google", "web design services", "website redesign", "lead generation services",
  "crypto", "bitcoin", "forex", "casino", "loan offer", "business funding", "merchant cash advance",
  "i tried emailing you", "quick zoom", "outsourc", "white label", "appointment setting",
];

function looksGibberish(s: string): boolean {
  const t = (s || "").trim();
  if (t.length < 10) return false;
  // Long run with no spaces and random caps, e.g. "jOJAgIXLLYjDqr"
  const words = t.split(/\s+/);
  for (const w of words) {
    if (w.length >= 10 && !/[@.\/]/.test(w)) {
      const caps = (w.match(/[A-Z]/g) || []).length;
      const vowels = (w.match(/[aeiouAEIOU]/g) || []).length;
      const transitions = (w.match(/[a-z][A-Z]/g) || []).length;
      if (transitions >= 3 || (caps >= 4 && caps < w.length - 1) || vowels / w.length < 0.12) return true;
    }
  }
  return false;
}

export function looksLikeSpam(fields: { name?: string; message?: string; email?: string }): string | null {
  const name = fields.name || "";
  const msg = (fields.message || "").toLowerCase();
  if (looksGibberish(name)) return "gibberish_name";
  if (msg && !msg.trim().includes(" ") && looksGibberish(fields.message || "")) return "gibberish_message";
  for (const p of SPAM_PHRASES) {
    const re = p.length <= 4 ? new RegExp(`\\b${p}\\b`) : null;
    if (re ? re.test(msg) : msg.includes(p)) return "sales_pitch";
  }
  const links = (msg.match(/https?:\/\/|www\./g) || []).length;
  if (links >= 2) return "links";
  return null;
}

async function verifyTurnstile(token: string, ip: string, secretKey: string): Promise<boolean> {
  if (!token) return false;
  try {
    const form = new URLSearchParams({ secret: secretKey, response: token });
    if (ip && ip !== "unknown") form.set("remoteip", ip);
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const data: any = await res.json();
    return !!data?.success;
  } catch {
    // If Cloudflare is unreachable, don't lock real customers out; the other
    // layers still apply.
    return true;
  }
}

async function logSpam(form: string, reason: string, ip: string, body: any) {
  try {
    const store = getStore("spam-log");
    const safe = { ...body };
    delete safe.formToken; delete safe.turnstileToken; delete safe.password;
    await store.setJSON(`${Date.now()}-${crypto.randomBytes(4).toString("hex")}`, { form, reason, ip, body: safe, at: Date.now() });
  } catch {}
}

export async function guardForm(
  req: Request,
  body: any,
  opts: { form: string; contentCheck?: { name?: string; message?: string; email?: string } }
): Promise<Result> {
  const ip = clientIp(req);

  // 1. Honeypot
  if (typeof body?.website === "string" && body.website.trim()) {
    await logSpam(opts.form, "honeypot", ip, body);
    return { ok: false, status: 200, error: "", silent: true, reason: "honeypot" };
  }

  // 2. Signed, aged, one-time form token
  const token = typeof body?.formToken === "string" ? body.formToken : "";
  const parts = token.split(".");
  const refresh = "Please refresh the page and try again.";
  if (parts.length !== 3) {
    await logSpam(opts.form, "no_token", ip, body);
    return { ok: false, status: 400, error: refresh, reason: "no_token" };
  }
  const [ts, nonce, sig] = parts;
  const expected = crypto.createHmac("sha256", secret()).update(`form:${ts}.${nonce}`).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    await logSpam(opts.form, "bad_token", ip, body);
    return { ok: false, status: 400, error: refresh, reason: "bad_token" };
  }
  const age = Date.now() - Number(ts);
  if (!(age >= MIN_FILL_MS)) {
    await logSpam(opts.form, "too_fast", ip, body);
    return { ok: false, status: 400, error: "That was quick! Please wait a moment and submit again.", reason: "too_fast" };
  }
  if (age > MAX_AGE_MS) return { ok: false, status: 400, error: refresh, reason: "expired" };

  const nonces = getStore({ name: "form-nonces", consistency: "strong" });
  if (await nonces.get(nonce)) {
    await logSpam(opts.form, "replay", ip, body);
    return { ok: false, status: 400, error: refresh, reason: "replay" };
  }
  await nonces.set(nonce, String(Date.now()));

  // 3. Turnstile (only once both keys are configured)
  const ts2 = turnstileConfig();
  if (ts2) {
    const ok = await verifyTurnstile(typeof body?.turnstileToken === "string" ? body.turnstileToken : "", ip, ts2.secretKey);
    if (!ok) {
      await logSpam(opts.form, "turnstile_failed", ip, body);
      return { ok: false, status: 400, error: "Please complete the quick verification and try again.", reason: "turnstile" };
    }
  }

  // 4. Rate limit per IP per form
  try {
    const rl = getStore({ name: "form-rate-limit", consistency: "strong" });
    const key = `${opts.form}:${ip}`;
    const now = Date.now();
    const rec: any = (await rl.get(key, { type: "json" })) || { hits: [] };
    const hits = (rec.hits || []).filter((t: number) => now - t < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) {
      await logSpam(opts.form, "rate_limited", ip, body);
      return { ok: false, status: 429, error: "Too many submissions. Please try again in a few minutes.", reason: "rate_limited" };
    }
    hits.push(now);
    await rl.setJSON(key, { hits });
  } catch {}

  // 5. Content filter (lead forms)
  if (opts.contentCheck) {
    const reason = looksLikeSpam(opts.contentCheck);
    if (reason) {
      await logSpam(opts.form, reason, ip, body);
      return { ok: false, status: 200, error: "", silent: true, reason };
    }
  }

  return { ok: true };
}
