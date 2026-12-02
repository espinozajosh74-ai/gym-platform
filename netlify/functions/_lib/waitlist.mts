import crypto from "node:crypto";
import { tstore, getConfig } from "./tenant.mts";
import { sendEmail, sendSms } from "./mailer.mts";
import { friendly } from "./time.mts";

// Waitlist for full classes. When a spot opens, the first person waiting is
// OFFERED it for `waitlistClaimMinutes`; if they don't claim in time (see the
// automation cron), it passes to the next person. Claiming books them through
// the normal booking path, so credits/payment rules still apply.

export type WaitEntry = {
  id: string; occKey: string; serviceId: string; startTime: number; clientEmail: string; clientName: string; phone?: string;
  status: "waiting" | "offered" | "claimed" | "expired" | "left"; joinedAt: number;
  offerToken?: string | null; offerExpires?: number | null; offeredAt?: number;
};

const key = (occKey: string, joinedAt: number, email: string) => `${occKey}|${String(joinedAt).padStart(14, "0")}|${email}`;

export async function joinWaitlist(e: { occKey: string; serviceId: string; startTime: number; clientEmail: string; clientName: string; phone?: string }): Promise<{ ok: boolean; position?: number; error?: string }> {
  const cfg = await getConfig();
  if (!cfg.booking.waitlistEnabled) return { ok: false, error: "Waitlist is turned off." };
  const store = tstore("waitlist");
  const { blobs } = await store.list({ prefix: e.occKey + "|" });
  const rows = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as WaitEntry[];
  const email = e.clientEmail.toLowerCase();
  if (rows.some((r) => r.clientEmail === email && (r.status === "waiting" || r.status === "offered"))) return { ok: false, error: "You're already on this waitlist." };
  const joinedAt = Date.now();
  const entry: WaitEntry = { id: key(e.occKey, joinedAt, email), occKey: e.occKey, serviceId: e.serviceId, startTime: e.startTime, clientEmail: email, clientName: e.clientName, phone: e.phone, status: "waiting", joinedAt };
  await store.setJSON(entry.id, entry);
  return { ok: true, position: rows.filter((r) => r.status === "waiting" || r.status === "offered").length + 1 };
}

export async function leaveWaitlist(occKey: string, email: string): Promise<void> {
  const store = tstore("waitlist");
  const { blobs } = await store.list({ prefix: occKey + "|" });
  for (const b of blobs) {
    const r: any = await store.get(b.key, { type: "json" });
    if (r && r.clientEmail === email.toLowerCase() && (r.status === "waiting" || r.status === "offered")) await store.setJSON(b.key, { ...r, status: "left" });
  }
}

// Offer the open spot to the next person in line. Returns true if someone was notified.
export async function promoteWaitlist(occKey: string): Promise<boolean> {
  const cfg = await getConfig();
  if (!cfg.booking.waitlistEnabled) return false;
  const store = tstore("waitlist");
  const { blobs } = await store.list({ prefix: occKey + "|" });
  const rows = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean) as WaitEntry[];
  if (rows.some((r) => r.status === "offered" && (r.offerExpires || 0) > Date.now())) return false; // an offer is already out
  const next = rows.filter((r) => r.status === "waiting").sort((a, b) => a.joinedAt - b.joinedAt)[0];
  if (!next) return false;
  if (next.startTime < Date.now()) return false;
  const token = crypto.randomBytes(18).toString("base64url");
  const expires = Date.now() + cfg.booking.waitlistClaimMinutes * 60000;
  await store.setJSON(next.id, { ...next, status: "offered", offerToken: token, offerExpires: expires, offeredAt: Date.now() });
  const link = `${cfg.business.websiteUrl}/schedule.html?claim=${token}`;
  const when = friendly(next.startTime, cfg.business.timezone);
  const text = `A spot opened up for ${when}. It's yours for the next ${cfg.booking.waitlistClaimMinutes} minutes: ${link}`;
  await sendEmail({ to: next.clientEmail, transactional: true, kind: "waitlist_offer", subject: `A spot opened: ${when}`, text: `Hi ${next.clientName.split(" ")[0] || "there"},\n\n${text}\n\nAfter that it goes to the next person.\n\n${cfg.business.name}` });
  if (next.phone) await sendSms({ to: next.phone, transactional: true, kind: "waitlist_offer", text: `${cfg.business.name}: ${text}` });
  return true;
}

// Called by the cron: expire stale offers and pass each spot along.
export async function expireWaitlistOffers(): Promise<number> {
  const store = tstore("waitlist");
  const { blobs } = await store.list();
  let n = 0;
  const toPromote = new Set<string>();
  for (const b of blobs) {
    const r: any = await store.get(b.key, { type: "json" });
    if (!r) continue;
    if (r.status === "offered" && (r.offerExpires || 0) < Date.now()) { await store.setJSON(b.key, { ...r, status: "expired" }); toPromote.add(r.occKey); n++; }
    else if ((r.status === "waiting" || r.status === "offered") && r.startTime < Date.now()) await store.setJSON(b.key, { ...r, status: "expired" });
  }
  for (const k of toPromote) await promoteWaitlist(k);
  return n;
}

export async function findOfferByToken(token: string): Promise<WaitEntry | null> {
  const store = tstore("waitlist");
  const { blobs } = await store.list();
  for (const b of blobs) {
    const r: any = await store.get(b.key, { type: "json" });
    if (r && r.offerToken === token && r.status === "offered" && (r.offerExpires || 0) > Date.now()) return r;
  }
  return null;
}

export async function markClaimed(entry: WaitEntry): Promise<void> {
  await tstore("waitlist").setJSON(entry.id, { ...entry, status: "claimed", offerToken: null });
}
