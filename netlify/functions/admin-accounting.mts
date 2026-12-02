import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import { getConfig, tstore } from "./_lib/tenant.mts";
import { getStripe } from "./_lib/stripe.mts";
import { SESSIONS_STORE } from "./_lib/sessions.mts";
import { zonedMs, addDays, ymdIn } from "./_lib/time.mts";
import type { Config } from "@netlify/functions";

// Accounting export (no paid connector): a clean CSV of money in/out for a date
// range that imports into QuickBooks Online ("Transactions" import), Xero, or a
// spreadsheet. Sources: Stripe charges + refunds (with processing fees), POS
// sales, and our gym-billed trainer sessions. Category column maps to an income account.

const csvCell = (v: any) => { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };

export default async (req: Request) => {
  const a = await requireAccess(req, "accounting");
  if (a instanceof Response) return a;
  const cfg = await getConfig();
  const tz = cfg.business.timezone;
  const u = new URL(req.url);
  const today = ymdIn(Date.now(), tz);
  const start = u.searchParams.get("start") || addDays(today, -30), end = u.searchParams.get("end") || today;
  const from = zonedMs(start, "00:00", tz), to = zonedMs(addDays(end, 1), "00:00", tz);
  const rows: { date: string; description: string; amount: number; fee: number; customer: string; category: string; method: string; reference: string; source: string }[] = [];
  const d = (ms: number) => ymdIn(ms, tz);
  const warnings: string[] = [];

  // Stripe charges (paid, in range) with the processing fee from the balance transaction.
  try {
    const stripe: any = getStripe();
    let starting_after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res: any = await stripe.charges.list({ limit: 100, created: { gte: Math.floor(from / 1000), lt: Math.floor(to / 1000) }, expand: ["data.balance_transaction"], ...(starting_after ? { starting_after } : {}) });
      for (const c of res.data) {
        if (!c.paid || c.status === "failed") continue;
        const kind = c.metadata?.kind || (c.invoice ? "subscription" : "other");
        const category = ({ subscription: "Membership revenue", overage_session: "Session fees", late_cancel_session: "Session fees", voucher: "Voucher packages", voucher_auto_repurchase: "Voucher packages", pos_sale: "POS sales", client_booking: "Bookings", gift_card: "Gift cards" } as Record<string, string>)[kind] || "Other revenue";
        rows.push({ date: d(c.created * 1000), description: c.description || kind, amount: c.amount / 100, fee: ((c.balance_transaction?.fee) || 0) / 100, customer: c.billing_details?.name || c.receipt_email || "", category, method: c.payment_method_details?.type || "", reference: c.id, source: "stripe" });
        if (c.amount_refunded) rows.push({ date: d(c.created * 1000), description: "Refund: " + (c.description || kind), amount: -c.amount_refunded / 100, fee: 0, customer: c.billing_details?.name || "", category, method: c.payment_method_details?.type || "", reference: c.id + "-refund", source: "stripe" });
      }
      if (!res.has_more) break;
      starting_after = res.data[res.data.length - 1].id;
    }
  } catch (e: any) { warnings.push("Stripe charges unavailable: " + (e?.message || "error")); }

  // Cash / other POS sales (card POS sales are already in the Stripe list).
  const pos = tstore("pos-sales");
  const pb = await pos.list();
  for (const b of pb.blobs) {
    const s: any = await pos.get(b.key, { type: "json" });
    if (!s || s.at < from || s.at >= to || s.status !== "paid" || s.method === "card" || s.method === "comp") continue;
    rows.push({ date: d(s.at), description: "POS: " + s.lines.map((l: any) => l.name).join(", ").slice(0, 100), amount: (s.chargedCents || (s.method === "credits" ? 0 : s.totalCents)) / 100, fee: 0, customer: s.clientName || "", category: "POS sales", method: s.method, reference: s.id, source: "pos" });
  }
  rows.sort((x, y) => x.date.localeCompare(y.date));

  const totals = { gross: rows.reduce((s, r) => s + r.amount, 0), fees: rows.reduce((s, r) => s + r.fee, 0) };
  const byCategory: Record<string, number> = {};
  for (const r of rows) byCategory[r.category] = (byCategory[r.category] || 0) + r.amount;

  if (u.searchParams.get("format") === "csv") {
    const fmt = u.searchParams.get("layout") === "qbo" ? "qbo" : "full";
    const head = fmt === "qbo" ? ["Date", "Description", "Amount"] : ["Date", "Description", "Amount", "Processing fee", "Net", "Customer", "Category", "Payment method", "Reference", "Source"];
    const lines = [head.join(",")];
    for (const r of rows) lines.push((fmt === "qbo" ? [r.date, `${r.category}: ${r.description}`, r.amount.toFixed(2)] : [r.date, r.description, r.amount.toFixed(2), r.fee.toFixed(2), (r.amount - r.fee).toFixed(2), r.customer, r.category, r.method, r.reference, r.source]).map(csvCell).join(","));
    if (fmt === "qbo") for (const r of rows) if (r.fee) lines.push([r.date, `Stripe processing fee (${r.reference})`, (-r.fee).toFixed(2)].map(csvCell).join(","));
    return new Response(lines.join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${cfg.business.shortName.toLowerCase()}-accounting-${start}-to-${end}.csv"` } });
  }
  return json({ start, end, rows, totals, byCategory, warnings });
};
export const config: Config = { path: "/api/admin/accounting" };
