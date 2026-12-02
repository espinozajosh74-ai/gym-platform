declare const Netlify: any;

import { getStore } from "@netlify/blobs";
import dist from "../../../distribution.json";

// ---------------------------------------------------------------------------
// Tenant layer (productization foundation, no-cost).
//
// Everything business-specific (name, prices, cancellation rules, services,
// payroll, automations) lives in ONE config record instead of being hard-coded.
// Apollo is simply the default tenant: with no stored config, every getter
// returns Apollo's current values, so nothing about today's behavior changes.
//
// Data isolation: `tstore(name)` returns a store scoped to the tenant. For the
// default tenant ("apollo") the store name is unchanged, so all existing data
// keeps working. For any other tenant ID the name is prefixed ("<id>--name").
// A second business can later be served by a separate deploy with TENANT_ID
// set, or by routing requests to a tenant ID, with zero data overlap.
// ---------------------------------------------------------------------------

export const DEFAULT_TENANT = "apollo";

export function tenantId(): string {
  const v = Netlify?.env?.get?.("TENANT_ID");
  return (typeof v === "string" && /^[a-z0-9-]{2,40}$/.test(v)) ? v : DEFAULT_TENANT;
}

export function tstore(name: string) {
  const id = tenantId();
  return getStore({ name: id === DEFAULT_TENANT ? name : `${id}--${name}`, consistency: "strong" });
}

export type ServiceDef = {
  id: string;
  name: string;
  kind: "pt" | "class" | "recovery";
  durationMin: number;
  priceCents: number; // walk-in / drop-in price
  creditCost: number; // credits used when booked with a credit
  capacity: number; // 1 for one-on-one
  active: boolean;
  // If set, "Book" sends the client to an existing booking page instead of the
  // built-in scheduler (Apollo's Cold Plunge / Longevity Lab keep their own flows).
  externalUrl?: string;
};

// One tile in the client app's Shop tab. "credits" = buy a pack of session credits with the card on file;
// "link" = open an existing page (membership, gift cards, checkout pages) inside the app.
export type ShopItem = { id: string; title: string; blurb: string; kind: "credits" | "link"; credits?: number; priceCents?: number; url?: string; active: boolean };

export type TenantConfig = {
  setupComplete: boolean;
  // full = this install serves the gym's whole website; plugin = booking widgets embedded on an existing site.
  siteMode: "full" | "plugin";
  embedOrigins: string[]; // sites allowed to embed the widgets (plugin mode)
  appDomain: string; // verified custom domain for the app / booking site (set by the domain wizard step)
  vertical: "pt_gym" | "boutique_studio" | "recovery" | "mixed";
  business: {
    name: string; shortName: string; logoUrl: string; brandColor: string; accentColor: string;
    timezone: string; supportEmail: string; phone: string; address: string; websiteUrl: string;
    googleReviewUrl: string;
    theme: "dark" | "light"; font: "inter" | "serif" | "rounded"; homeHeadline: string; homeSub: string; showPoweredBy: boolean;
  };
  cancellation: {
    lateCancelWindowMinutes: number;
    // Client late cancels / no-shows count as one of the client's own credits
    // (never a card charge). If the client has none, the session is just marked
    // forfeited and the front desk is told.
    lateCancelUsesCredit: boolean;
    noShowUsesCredit: boolean;
  };
  booking: {
    windowDays: number; minNoticeMinutes: number; slotStepMinutes: number;
    waitlistEnabled: boolean; waitlistClaimMinutes: number; selfBookingEnabled: boolean;
    // How a CLIENT pays when self-booking:
    //   none            -> client pays nothing at booking (Apollo: the trainer is billed by the existing
    //                      session billing; a client's late cancel simply uses the trainer's voucher)
    //   credits         -> client spends credits from their own balance
    //   credits_or_card -> credits first, then their saved card at the service price
    clientPays: "none" | "credits" | "credits_or_card";
    services: ServiceDef[];
  };
  dunning: { enabled: boolean; retryAfterDays: number[]; holdAfterFailures: number; emailTrainer: boolean };
  payroll: {
    mode: "staff_commission" | "facility_fee"; // pay staff vs. staff pay the facility
    period: "weekly" | "biweekly" | "semi_monthly" | "monthly";
    defaultCommissionPercent: number; defaultFlatPerSessionCents: number;
  };
  automations: Record<string, { enabled: boolean; subject: string; body: string; days?: number; sessions?: number }>;
  pos: { taxPercent: number; products: { id: string; name: string; priceCents: number; active: boolean }[] };
  referrals: { enabled: boolean; rewardCredits: number; friendDiscountPercent: number };
  pipeline: { stages: string[]; followUpAfterHours: number; noShowRecovery: boolean };
  features: Record<string, boolean>;
  shop: { items: ShopItem[] };
};

export const DEFAULT_CONFIG: TenantConfig = {
  setupComplete: true, // Apollo is already live
  siteMode: "full",
  embedOrigins: [],
  appDomain: "",
  vertical: "mixed",
  business: {
    name: "Your Gym", shortName: "Apollo", logoUrl: "", brandColor: "#C6A15B", accentColor: "#0B0E14",
    timezone: "America/Los_Angeles", supportEmail: "", phone: "", address: "",
    websiteUrl: "", googleReviewUrl: "",
    theme: "dark", font: "inter", homeHeadline: "", homeSub: "", showPoweredBy: false,
  },
  cancellation: { lateCancelWindowMinutes: 30, lateCancelUsesCredit: true, noShowUsesCredit: true },
  booking: {
    windowDays: 30, minNoticeMinutes: 60, slotStepMinutes: 30, waitlistEnabled: true, waitlistClaimMinutes: 30, selfBookingEnabled: true, clientPays: "none",
    services: [
      { id: "pt60", name: "Personal Training (60 min)", kind: "pt", durationMin: 60, priceCents: 3000, creditCost: 1, capacity: 1, active: true },
      { id: "pt30", name: "Personal Training (30 min)", kind: "pt", durationMin: 30, priceCents: 2000, creditCost: 1, capacity: 1, active: true },
    ],
  },
  dunning: { enabled: false, retryAfterDays: [1, 3, 5, 7], holdAfterFailures: 3, emailTrainer: true },
  payroll: { mode: "facility_fee", period: "semi_monthly", defaultCommissionPercent: 0, defaultFlatPerSessionCents: 0 },
  automations: {
    welcome: { enabled: false, subject: "Welcome to {{business}}, {{firstName}}", body: "Hi {{firstName}},\n\nWelcome to {{business}}! Book your next session any time here: {{bookingUrl}}\n\nSee you soon,\nThe {{business}} team" },
    win_back: { enabled: false, days: 21, subject: "We miss you, {{firstName}}", body: "Hi {{firstName}},\n\nIt's been a few weeks since your last visit. Grab a time that works and get back on track: {{bookingUrl}}\n\n{{business}}" },
    low_credits: { enabled: false, sessions: 2, subject: "Your sessions are running low", body: "Hi {{firstName}},\n\nYou have {{credits}} session(s) left. Renew in one click so your schedule never has a gap: {{portalUrl}}\n\n{{business}}" },
    renewal_reminder: { enabled: false, days: 3, subject: "Your membership renews soon", body: "Hi {{firstName}},\n\nYour {{business}} membership renews on {{renewDate}}. Nothing to do unless you want to change or pause it: {{portalUrl}}\n\n{{business}}" },
    low_vouchers: { enabled: false, sessions: 2, subject: "Your session package is almost used up", body: "Hi {{firstName}},\n\nYou have {{credits}} session(s) left in your package. Top up so billing stays at your package rate: {{portalUrl}}\n\n{{business}}" },
    noshow_recovery: { enabled: false, subject: "We missed you, {{firstName}}", body: "Hi {{firstName}},\n\nLooks like today didn't work out, no problem at all. Pick a new time here: {{bookingUrl}}\n\n{{business}}" },
    birthday: { enabled: false, subject: "Happy birthday, {{firstName}}!", body: "Happy birthday from all of us at {{business}}! Enjoy a complimentary session on us this month: {{bookingUrl}}" },
    review_request: { enabled: false, sessions: 3, subject: "How are we doing, {{firstName}}?", body: "Hi {{firstName}},\n\nYou've trained with us {{sessions}} times, so we'd love your honest feedback. It takes 20 seconds: {{reviewUrl}}\n\nThank you!\n{{business}}" },
  },
  pos: { taxPercent: 0, products: [] },
  referrals: { enabled: true, rewardCredits: 1, friendDiscountPercent: 0 },
  pipeline: { stages: ["new", "contacted", "booked", "showed", "won", "lost"], followUpAfterHours: 24, noShowRecovery: true },
  shop: { items: [
    { id: "memberships", title: "Training memberships", blurb: "Monthly personal training with a trainer.", kind: "link", url: "/memberships.html", active: true },
    { id: "gift", title: "Gift cards", blurb: "Give someone a session.", kind: "link", url: "/gift-cards.html", active: true },
  ] },
  features: { selfBooking: true, waitlist: true, pos: true, checkin: true, payroll: true, reports: true, automations: true, pipeline: true },
};

function merge(base: any, patch: any): any {
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== "object" || base === null || typeof patch !== "object" || patch === null) {
    return patch === undefined ? base : patch;
  }
  const out: any = { ...base };
  for (const k of Object.keys(patch)) out[k] = k in base ? merge(base[k], patch[k]) : patch[k];
  return out;
}

// Sold copies ship with distribution.json { "fresh": true }: they start as a blank gym that must run the
// setup wizard, instead of inheriting Apollo's name, services and shop items. Apollo's own site is unchanged.
const FRESH = !!(dist as any).fresh;
const BASE: TenantConfig = FRESH ? {
  ...DEFAULT_CONFIG, setupComplete: false,
  business: { ...DEFAULT_CONFIG.business, name: "Your Gym", shortName: "Your Gym", supportEmail: "", websiteUrl: "" },
  booking: { ...DEFAULT_CONFIG.booking, clientPays: "credits", services: [] },
  shop: { items: [] },
} : DEFAULT_CONFIG;

const CONFIG_KEY = "config";

export async function getConfig(): Promise<TenantConfig> {
  try {
    const stored = await tstore("tenant-config").get(CONFIG_KEY, { type: "json" });
    if (stored) {
      const cfg = merge(BASE, stored) as TenantConfig;
      // Brand-new tenants (no stored config) are not "set up" until the wizard saves.
      return cfg;
    }
  } catch (e) { console.error("getConfig failed:", e); }
  // No stored config: Apollo (default tenant) is live as-is; other tenants must run the wizard.
  return { ...BASE, setupComplete: FRESH ? false : tenantId() === DEFAULT_TENANT };
}

export async function saveConfig(patch: any): Promise<TenantConfig> {
  const store = tstore("tenant-config");
  const current = (await store.get(CONFIG_KEY, { type: "json" })) || {};
  const next = merge(current, patch);
  await store.setJSON(CONFIG_KEY, next);
  return getConfig();
}

// Fills {{placeholders}} in automation / email templates.
export function renderTemplate(tpl: string, vars: Record<string, any>): string {
  return String(tpl || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => (vars[k] === undefined || vars[k] === null ? "" : String(vars[k])));
}

export function siteUrl(cfg: TenantConfig): string {
  return (cfg.appDomain ? "https://" + cfg.appDomain : (cfg.business.websiteUrl || "")).replace(/\/$/, "");
}

// Money helper shared by new features.
export function dollars(cents: number): string {
  return "$" + (Math.round(cents) / 100).toFixed(2);
}

// Pacific-style date helpers, driven by the tenant's timezone.
export function ymdInTz(ms: number, tz: string): string {
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: tz });
}
