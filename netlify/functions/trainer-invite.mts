import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";
import { json, getAdminSessionFromRequest } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  const name = (body?.name || "").trim();
  const email = (body?.email || "").trim().toLowerCase();
  if (!name || !email || !email.includes("@")) {
    return json({ error: "A valid name and email are required." }, { status: 400 });
  }

  const store = getStore("trainers");
  const existing = await store.get(email, { type: "json" });
  if (existing && existing.status === "active") {
    return json({ error: "This trainer already has an active account. Use Billing tools to manage them instead." }, { status: 409 });
  }

  // billingExempt (complimentary/test account: sessions are never billed and no
  // payment method is required) can only be set by a signed-in admin.
  const isAdmin = !!getAdminSessionFromRequest(req)?.email;
  const billingExempt = isAdmin && typeof body?.billingExempt === "boolean" ? body.billingExempt : !!existing?.billingExempt;

  const inviteToken = crypto.randomBytes(24).toString("hex");
  const record = {
    name,
    email,
    status: "invited",
    passwordHash: null,
    voucherBalance: existing?.voucherBalance ?? 0,
    inviteToken,
    inviteExpiresAt: Date.now() + 1000 * 60 * 60 * 24 * 7,
    createdAt: existing?.createdAt ?? Date.now(),
    ...(billingExempt ? { billingExempt: true } : {}),
  };
  await store.setJSON(email, record);

  const url = new URL(req.url);
  const inviteLink = `${url.protocol}//${url.host}/trainer-onboard.html?token=${inviteToken}&email=${encodeURIComponent(email)}`;

  return json({ ok: true, inviteLink, expiresInDays: 7, billingExempt });
};

export const config: Config = { path: "/api/trainers/invite" };
