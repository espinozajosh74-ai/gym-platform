import { json } from "./_lib/auth.mts";
import { getConfig } from "./_lib/tenant.mts";
import { listSlots } from "./_lib/booking.mts";
import dist from "../../distribution.json";
import type { Config } from "@netlify/functions";

// Public, read-only: what can be booked and when. No personal data.
export default async (req: Request) => {
  const u = new URL(req.url);
  const cfg = await getConfig();
  if (u.pathname.endsWith("/config")) {
    return json({
      business: { name: cfg.business.name, shortName: cfg.business.shortName, accentColor: cfg.business.accentColor, supportEmail: cfg.business.supportEmail, phone: cfg.business.phone, address: cfg.business.address, theme: cfg.business.theme, font: cfg.business.font, homeHeadline: cfg.business.homeHeadline, homeSub: cfg.business.homeSub, poweredBy: cfg.business.showPoweredBy && (dist as any).poweredBy?.text ? (dist as any).poweredBy : null, brandColor: cfg.business.brandColor, logoUrl: cfg.business.logoUrl, timezone: cfg.business.timezone },
      embedOrigins: cfg.embedOrigins || [], siteMode: cfg.siteMode,
      selfBookingEnabled: cfg.booking.selfBookingEnabled, clientPays: cfg.booking.clientPays, waitlistEnabled: cfg.booking.waitlistEnabled,
      lateCancelWindowMinutes: cfg.cancellation.lateCancelWindowMinutes, lateCancelUsesCredit: cfg.cancellation.lateCancelUsesCredit,
      services: cfg.booking.services.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, kind: s.kind, durationMin: s.durationMin, priceCents: s.priceCents, capacity: s.capacity, externalUrl: s.externalUrl || null })),
    });
  }
  const service = u.searchParams.get("service") || "";
  const { slots, service: svc } = await listSlots({
    serviceId: service, fromYmd: u.searchParams.get("from") || undefined,
    days: Number(u.searchParams.get("days")) || undefined, trainerEmail: u.searchParams.get("trainer") || undefined,
  });
  if (!svc) return json({ error: "Unknown service." }, { status: 404 });
  return json({ service: { id: svc.id, name: svc.name, kind: svc.kind, durationMin: svc.durationMin }, slots });
};
export const config: Config = { path: ["/api/book/config", "/api/book/slots"] };
