import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  // Admin-only: creating or resetting a client invite must not be open to the public.
  const admin = getAdminSessionFromRequest(req);
  if (!admin?.email) return json({ error: "Not signed in." }, { status: 401 });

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

  const store = getStore("clients");
  const existing = await store.get(email, { type: "json" });
  if (existing && existing.status === "active") {
    return json({ error: "This client already has an active account." }, { status: 409 });
  }

  const inviteToken = crypto.randomBytes(24).toString("hex");
  const record = {
    name,
    email,
    status: "invited",
    passwordHash: null,
    membershipStatus: existing?.membershipStatus ?? "none",
    inviteToken,
    inviteExpiresAt: Date.now() + 1000 * 60 * 60 * 24 * 7,
    createdAt: existing?.createdAt ?? Date.now(),
  };
  await store.setJSON(email, record);

  const url = new URL(req.url);
  const inviteLink = `${url.protocol}//${url.host}/client-onboard.html?token=${inviteToken}&email=${encodeURIComponent(email)}`;

  return json({ ok: true, inviteLink, expiresInDays: 7 });
};

export const config: Config = { path: "/api/clients/invite" };
