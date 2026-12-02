import { env as env } from "./secrets.mts";
import { getStore } from "@netlify/blobs";

// Trainer pages on /trainers (Trainer Portal -> "My our gym Page").
//
// Two page types, kept clearly separate for California contractor rules (AB5):
// - "staff": our gym's own coaches (owners/employees). our gym-branded page, our gym
//   title, our gym offers. Session requests are our gym leads (lead list + Quo text).
// - "independent": independent trainers who rent space at our gym. Labeled as an
//   independent business on every page; they write their own content and set
//   their own services and prices (no prices shown on the page). Session requests are
//   delivered to the trainer; our gym also logs the contact in its lead list (log only:
//   no our gym alert email, no our gym text). The page tells visitors this.
//   our gym reviews pages for accuracy and brand fit, nothing more.
//
// A trainer's type is set by our gym, not chosen freely by the trainer: STAFF_EMAILS
// below plus an Admin override (Admin -> Trainer Pages). Independent trainers can
// build a page while on the Unlimited membership; staff always can.
export const STAFF_EMAILS = ["", ""];

export const PROFILES_STORE = "trainer-profiles";   // key: trainer email -> Profile; "slug:<slug>" -> email
export const PHOTOS_STORE = "trainer-photos";       // key: "<email>/<slot>" -> image bytes
export const REQUESTS_STORE = "trainer-requests";   // key: "<email>|<ts>" -> session request
export const PHOTO_SLOTS = ["headshot", "action-1", "action-2", "action-3"];
export const MAX_PHOTO_BYTES = 1_500_000;

export const SPECIALTIES = [
  "Strength for 40+", "Post-rehab / injury return", "Weight loss", "Sports performance",
  "Prenatal / postnatal", "Mobility", "Seniors / active aging", "Golf / tennis / pickleball",
];

export type TrainerType = "staff" | "independent";
export type ProfileStatus = "draft" | "submitted" | "changes" | "approved";

export const profiles = () => getStore({ name: PROFILES_STORE, consistency: "strong" });
export const photos = () => getStore({ name: PHOTOS_STORE, consistency: "strong" });
export const requests = () => getStore({ name: REQUESTS_STORE, consistency: "strong" });

export const str = (v: any, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function slugify(s: string): string {
  return (s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "trainer";
}

/** Type our gym has assigned this trainer (Admin override wins, then the staff list). */
export function trainerTypeFor(email: string, profile?: any): TrainerType {
  if (profile?.typeOverride === "staff" || profile?.typeOverride === "independent") return profile.typeOverride;
  return STAFF_EMAILS.includes(String(email || "").toLowerCase()) ? "staff" : "independent";
}

/** Who may build a page: staff always; independent trainers while on an active Unlimited membership (or Admin-allowed). */
export function canBuildPage(trainer: any, profile?: any): boolean {
  const type = trainerTypeFor(trainer?.email, profile);
  if (type === "staff") return true;
  if (profile?.adminAllowed) return true;
  return trainer?.membershipPlan === "unlimited" && trainer?.membershipStatus === "active";
}

/** Clean the editable part of a submission. Type-specific fields are kept only for their type. */
export function cleanProfileInput(b: any, type: TrainerType) {
  const specialties = (Array.isArray(b?.specialties) ? b.specialties : [])
    .map((s: any) => str(s, 40)).filter((s: string) => SPECIALTIES.includes(s)).slice(0, 4);
  const testimonials = (Array.isArray(b?.testimonials) ? b.testimonials : []).slice(0, 2)
    .map((t: any) => ({ quote: str(t?.quote, 400), by: str(t?.by, 60), permission: t?.permission === true }))
    .filter((t: any) => t.quote && t.by);
  const url = (v: any) => {
    const s = str(v, 200);
    if (!s) return "";
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s.replace(/^@/, "")}`;
    try { const u = new URL(withProto); return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : ""; } catch { return ""; }
  };
  const ig = str(b?.instagram, 80).replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/^@/, "").replace(/\/.*$/, "");
  const base = {
    displayName: str(b?.displayName, 80),
    shortBio: str(b?.shortBio, 320),
    about: str(b?.about, 2000),
    specialties,
    specialtyOther: str(b?.specialtyOther, 60),
    certifications: str(b?.certifications, 300),
    yearsCoaching: Math.max(0, Math.min(60, parseInt(b?.yearsCoaching, 10) || 0)),
    bestFit: str(b?.bestFit, 160),
    availability: str(b?.availability, 200),
    languages: str(b?.languages, 120),
    instagram: /^[A-Za-z0-9._]{1,30}$/.test(ig) ? ig : "",
    website: url(b?.website),
    tiktok: url(b?.tiktok),
    youtube: url(b?.youtube),
    testimonials,
    mediaPermission: b?.mediaPermission === true,
  };
  if (type === "staff") {
    return { ...base, title: str(b?.title, 60) || "Coach, " + (env("BUSINESS_NAME") || "our gym") + "" };
  }
  return {
    ...base,
    requestEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(b?.requestEmail, 160)) ? str(b?.requestEmail, 160).toLowerCase() : "",
    insuranceExpires: /^\d{4}-\d{2}-\d{2}$/.test(str(b?.insuranceExpires, 10)) ? str(b?.insuranceExpires, 10) : "",
    independentAck: b?.independentAck === true,
  };
}

/** What's missing before a page can be submitted for review. */
export function missingForSubmit(p: any, type: TrainerType, hasHeadshot: boolean): string[] {
  const m: string[] = [];
  if (!p.displayName) m.push("name");
  if (!hasHeadshot) m.push("headshot");
  if (!p.shortBio || p.shortBio.length < 40) m.push("short bio (at least 40 characters)");
  if (!p.specialties?.length && !p.specialtyOther) m.push("at least one specialty");
  if (!p.certifications) m.push("certifications");
  if (!p.bestFit) m.push("who you work best with");
  if (!p.availability) m.push("days and times you train at " + (env("BUSINESS_NAME") || "our gym") + "");
  if (!p.mediaPermission) m.push("photo and content permission");
  if (p.testimonials?.some((t: any) => !t.permission)) m.push("client permission for each testimonial");
  if (type === "independent") {
    if (!p.insuranceExpires) m.push("liability insurance expiration date");
    if (!p.independentAck) m.push("independent business acknowledgment");
  }
  return m;
}

/** Fields shown on the public page (never insurance, request email or admin notes). */
export function publicView(profile: any) {
  const p = profile.published || {};
  const type: TrainerType = profile.publishedType || "independent";
  return {
    slug: profile.slug, type,
    displayName: p.displayName, title: type === "staff" ? p.title : "", shortBio: p.shortBio, about: p.about,
    specialties: [...(p.specialties || []), ...(p.specialtyOther ? [p.specialtyOther] : [])],
    certifications: p.certifications, yearsCoaching: p.yearsCoaching, bestFit: p.bestFit, availability: p.availability,
    languages: p.languages, instagram: p.instagram, website: p.website, tiktok: p.tiktok, youtube: p.youtube,
    testimonials: (p.testimonials || []).filter((t: any) => t.permission).map((t: any) => ({ quote: t.quote, by: t.by })),
    photos: profile.publishedPhotos || [],
  };
}

export async function findBySlug(slug: string): Promise<{ email: string; profile: any } | null> {
  const store = profiles();
  const email = await store.get(`slug:${slug}`, { type: "text" });
  if (!email) return null;
  const profile: any = await store.get(email, { type: "json" });
  return profile ? { email, profile } : null;
}

/** Reserve a unique slug for this trainer (keeps their existing one). */
export async function ensureSlug(email: string, name: string, current?: string): Promise<string> {
  if (current) return current;
  const store = profiles();
  const base = slugify(name || email.split("@")[0]);
  for (let i = 0; i < 50; i++) {
    const slug = i ? `${base}-${i + 1}` : base;
    const owner = await store.get(`slug:${slug}`, { type: "text" });
    if (!owner || owner === email) { await store.set(`slug:${slug}`, email); return slug; }
  }
  const slug = `${base}-${Date.now().toString(36)}`;
  await store.set(`slug:${slug}`, email);
  return slug;
}

export function esc(s: any): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
