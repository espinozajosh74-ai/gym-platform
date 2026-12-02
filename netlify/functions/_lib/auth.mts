import crypto from "node:crypto";
import { env } from "./secrets.mts";

declare const Netlify: any;

const SESSION_COOKIE = "apollo_trainer_session";

function getSecret(): string {
const s = env("SESSION_SECRET");
if (!s) throw new Error("SESSION_SECRET is not configured for this site.");
return s;
}

export function hashPassword(password: string): string {
const salt = crypto.randomBytes(16).toString("hex");
const hash = crypto.scryptSync(password, salt, 64).toString("hex");
return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
const [salt, hash] = (stored || "").split(":");
if (!salt || !hash) return false;
const check = crypto.scryptSync(password, salt, 64).toString("hex");
const a = Buffer.from(hash, "hex");
const b = Buffer.from(check, "hex");
if (a.length !== b.length) return false;
return crypto.timingSafeEqual(a, b);
}

function base64url(input: string): string {
return Buffer.from(input, "utf8").toString("base64url");
}

export function signSession(payload: Record<string, any>, maxAgeSeconds = 60 * 60 * 24 * 30): string {
const body = { ...payload, exp: Date.now() + maxAgeSeconds * 1000 };
const encoded = base64url(JSON.stringify(body));
const sig = crypto.createHmac("sha256", getSecret()).update(encoded).digest("base64url");
return `${encoded}.${sig}`;
}

export function verifySession(token: string): any | null {
if (!token) return null;
const [encoded, sig] = token.split(".");
if (!encoded || !sig) return null;
const expected = crypto.createHmac("sha256", getSecret()).update(encoded).digest("base64url");
const a = Buffer.from(sig);
const b = Buffer.from(expected);
if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
try {
const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
if (!payload.exp || payload.exp < Date.now()) return null;
return payload;
} catch {
return null;
}
}

export function getSessionFromRequest(req: Request): any | null {
const cookie = req.headers.get("cookie") || "";
const match = cookie.match(/apollo_trainer_session=([^;]+)/);
if (!match) return null;
return verifySession(decodeURIComponent(match[1]));
}

export function setSessionCookieHeader(token: string): string {
return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
}

export function clearSessionCookieHeader(): string {
return `${SESSION_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`;
}

export function json(data: any, init?: ResponseInit): Response {
return new Response(JSON.stringify(data), {
status: 200,
...init,
headers: { "content-type": "application/json", ...(init?.headers || {}) },
});
}

// --- Admin session (separate cookie/namespace from trainer sessions) ---

const ADMIN_SESSION_COOKIE = "apollo_admin_session";

export function getAdminSessionFromRequest(req: Request): any | null {
const cookie = req.headers.get("cookie") || "";
const match = cookie.match(/apollo_admin_session=([^;]+)/);
if (!match) return null;
const payload = verifySession(decodeURIComponent(match[1]));
if (!payload || payload.role !== "admin") return null;
return payload;
}

export function setAdminSessionCookieHeader(token: string): string {
return `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
}

export function clearAdminSessionCookieHeader(): string {
return `${ADMIN_SESSION_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`;
}

// --- Client session (separate cookie/namespace from trainer/admin sessions) ---

const CLIENT_SESSION_COOKIE = "apollo_client_session";

export function getClientSessionFromRequest(req: Request): any | null {
const cookie = req.headers.get("cookie") || "";
const match = cookie.match(/apollo_client_session=([^;]+)/);
if (!match) return null;
const payload = verifySession(decodeURIComponent(match[1]));
if (!payload || payload.role !== "client") return null;
return payload;
}

export function setClientSessionCookieHeader(token: string): string {
return `${CLIENT_SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
}

export function clearClientSessionCookieHeader(): string {
return `${CLIENT_SESSION_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`;
}
