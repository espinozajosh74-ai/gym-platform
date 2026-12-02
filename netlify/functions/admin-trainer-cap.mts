import { getStore } from "@netlify/blobs";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import { getStripe } from "./_lib/stripe.mts";
import type { Config } from "@netlify/functions";

// Admin-only. Sets (or clears) a monthly cap on a trainer's pay-as-you-go
// charges for the CURRENT month, e.g. "never charge Jenna more than $1,100 this
// month". Charges already made this month count toward the cap (read from Stripe),
// and the billing code (_lib/sessions.mts) enforces it on every later charge.
//
//   POST { email, capCents }            -> set the cap for this month
//   POST { email, clear: true }         -> remove the cap
//   POST { email }                      -> just report the current cap
const OFFSET_MS = 8 * 60 * 60 * 1000; // Pacific (PST) boundary, same as the billing code

function monthKey(): string {
  const d = new Date(Date.now() - OFFSET_MS);
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
}
function monthStartMs(): number {
  const d = new Date(Date.now() - OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) + OFFSET_MS;
}

export default async (req: Request) => {
  const session = getAdminSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try { body = await req.json(); } catch { body = {}; }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) return json({ error: "A trainer email is required." }, { status: 400 });

  const store = getStore({ name: "trainers", consistency: "strong" });
  const record: any = await store.get(email, { type: "json" });
  if (!record) return json({ error: "No trainer found with that email." }, { status: 404 });

  if (body?.clear === true) {
    delete record.monthlyChargeCap;
    await store.setJSON(email, record);
    return json({ ok: true, cleared: true });
  }

  const capCents = Number(body?.capCents);
  if (!body?.capCents) return json({ ok: true, cap: record.monthlyChargeCap || null });
  if (!Number.isInteger(capCents) || capCents < 100 || capCents > 1000000) {
    return json({ error: "capCents must be a whole number of cents (e.g. 110000 for $1,100)." }, { status: 400 });
  }

  // Charges already made this month (pay-as-you-go + late cancels), net of refunds.
  const stripe = getStripe();
  const since = monthStartMs();
  let spent = 0;
  const counted: { id: string; cents: number; kind: string }[] = [];
  for (const kind of ["overage_session", "late_cancel_session"]) {
    let page: string | undefined;
    for (let i = 0; i < 5; i++) {
      const res: any = await stripe.paymentIntents.search({
        query: `metadata['trainerEmail']:'${email.replace(/'/g, "")}' AND metadata['kind']:'${kind}' AND status:'succeeded'`,
        limit: 100,
        expand: ["data.latest_charge"],
        ...(page ? { page } : {}),
      });
      for (const pi of res.data) {
        if (pi.created * 1000 < since) continue;
        const cents = (pi.amount_received || pi.amount) - ((pi.latest_charge as any)?.amount_refunded || 0);
        if (cents > 0) { spent += cents; counted.push({ id: pi.id, cents, kind }); }
      }
      if (!res.has_more) break;
      page = res.next_page;
    }
  }

  record.monthlyChargeCap = { month: monthKey(), capCents, spentCents: spent, setBy: session.email, setAt: Date.now() };
  await store.setJSON(email, record);

  return json({
    ok: true,
    trainer: record.name || email,
    month: record.monthlyChargeCap.month,
    capCents,
    alreadyChargedCents: spent,
    remainingCents: Math.max(0, capCents - spent),
    charges: counted,
  });
};

export const config: Config = { path: "/api/admin/trainer-cap" };
