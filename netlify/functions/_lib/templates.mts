import { env as env } from "./secrets.mts";
// Starter templates by business type. Applying one fills in sensible services,
// cancellation rules and automation copy so a new business can go live in minutes.
// Everything remains editable afterwards in Admin -> Settings / Automations.

export type Template = { id: string; name: string; blurb: string; patch: any };

const svc = (id: string, name: string, kind: string, durationMin: number, priceCents: number, capacity = 1, creditCost = 1) => ({ id, name, kind, durationMin, priceCents, creditCost, capacity, active: true });

export const TEMPLATES: Record<string, Template> = {
  pt_gym: {
    id: "pt_gym", name: "Personal training gym", blurb: "One-on-one sessions with several trainers, packages, and a few small classes.",
    patch: {
      shop: { items: [{ id: "pack5", title: "5 sessions", blurb: "Save on a pack of five.", kind: "credits", credits: 5, priceCents: 42500, active: true }, { id: "pack10", title: "10 sessions", blurb: "Best value for steady training.", kind: "credits", credits: 10, priceCents: 80000, active: true }] },
      vertical: "pt_gym",
      cancellation: { lateCancelWindowMinutes: 1440, lateCancelUsesCredit: true, noShowUsesCredit: true },
      booking: { clientPays: "credits", minNoticeMinutes: 120, slotStepMinutes: 30, services: [svc("pt60", "Personal Training (60 min)", "pt", 60, 9000), svc("pt30", "Personal Training (30 min)", "pt", 30, 5500), svc("assess", "Free Fitness Assessment", "pt", 45, 0, 1, 0), svc("bootcamp", "Small Group Training", "class", 45, 2500, 8)] },
      payroll: { mode: "staff_commission", period: "semi_monthly", defaultCommissionPercent: 50 },
      automations: { win_back: { days: 14 }, low_credits: { sessions: 2 } },
    },
  },
  boutique_studio: {
    id: "boutique_studio", name: "Boutique fitness studio", blurb: "Scheduled group classes with capacity limits, waitlists, and class packs or memberships.",
    patch: {
      shop: { items: [{ id: "pack5", title: "5-class pack", blurb: "Five classes, use any time.", kind: "credits", credits: 5, priceCents: 13500, active: true }, { id: "pack10", title: "10-class pack", blurb: "Ten classes at a better rate.", kind: "credits", credits: 10, priceCents: 25000, active: true }] },
      vertical: "boutique_studio",
      cancellation: { lateCancelWindowMinutes: 720, lateCancelUsesCredit: true, noShowUsesCredit: true },
      booking: { clientPays: "credits", minNoticeMinutes: 30, waitlistEnabled: true, waitlistClaimMinutes: 20, services: [svc("class", "Group Class", "class", 50, 3000, 14), svc("private", "Private Session", "pt", 60, 9500), svc("intro", "Intro Class (first visit)", "class", 50, 1500, 14)] },
      payroll: { mode: "staff_commission", period: "biweekly", defaultFlatPerSessionCents: 3500 },
      automations: { win_back: { days: 21 }, low_credits: { sessions: 1 }, review_request: { sessions: 5 } },
    },
  },
  recovery: {
    id: "recovery", name: "Recovery & wellness studio", blurb: "Cold plunge, sauna, red light and similar by-appointment sessions with limited capacity.",
    patch: {
      shop: { items: [{ id: "pack5", title: "5 visits", blurb: "Five recovery sessions.", kind: "credits", credits: 5, priceCents: 11000, active: true }, { id: "pack10", title: "10 visits", blurb: "Ten sessions, best rate.", kind: "credits", credits: 10, priceCents: 20000, active: true }] },
      vertical: "recovery",
      cancellation: { lateCancelWindowMinutes: 240, lateCancelUsesCredit: true, noShowUsesCredit: true },
      booking: { clientPays: "credits_or_card", minNoticeMinutes: 60, slotStepMinutes: 30, services: [svc("plunge", "Cold Plunge", "recovery", 30, 2500), svc("sauna", "Infrared Sauna", "recovery", 45, 3000), svc("contrast", "Contrast Therapy (sauna + plunge)", "recovery", 60, 4500)] },
      payroll: { mode: "staff_commission", period: "monthly", defaultCommissionPercent: 0 },
      automations: { win_back: { days: 21 }, low_credits: { sessions: 1 }, review_request: { sessions: 2 } },
    },
  },
  mixed: {
    id: "mixed", name: "Training + recovery + classes (" + (env("BUSINESS_NAME") || "our gym") + " style)", blurb: "The full mix: 1:1 training, group classes and recovery, with each trainer billed per session.",
    patch: {
      shop: { items: [{ id: "pack5", title: "5 sessions", blurb: "Use on any service.", kind: "credits", credits: 5, priceCents: 15000, active: true }, { id: "pack10", title: "10 sessions", blurb: "Best value.", kind: "credits", credits: 10, priceCents: 28000, active: true }] },
      vertical: "mixed",
      cancellation: { lateCancelWindowMinutes: 30, lateCancelUsesCredit: true, noShowUsesCredit: true },
      booking: { clientPays: "none", minNoticeMinutes: 60 },
      payroll: { mode: "facility_fee", period: "semi_monthly" },
    },
  },
};

export function templateList() {
  return Object.values(TEMPLATES).map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, services: (t.patch.booking?.services || []).map((s: any) => s.name) }));
}
