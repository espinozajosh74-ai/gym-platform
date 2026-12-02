declare const Netlify: any;

import { getStripe } from "./stripe.mts";
import { env } from "./secrets.mts";

// Unlimited Trainer upsell: how much a voucher trainer has paid our gym for
// sessions in the last 30 days (voucher packages, auto-repurchase and
// pay-as-you-go charges all carry metadata.trainerEmail).
export const UNLIMITED_BASE_CENTS = 110000;

export async function trainerSpendLast30Days(email: string): Promise<{ cents: number; sessions: number }> {
  const safe = email.replace(/['"\\]/g, "");
  const since = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
  let cents = 0, sessions = 0;
  try {
    const res: any = await getStripe().paymentIntents.search({
      query: `metadata['trainerEmail']:'${safe}' AND status:'succeeded' AND created>${since}`,
      limit: 100,
    });
    for (const pi of res.data || []) {
      cents += pi.amount_received || pi.amount || 0;
      sessions += Number(pi.metadata?.sessions || 0) || 0;
    }
  } catch (e) {
    console.error("Trainer spend lookup failed:", e);
  }
  return { cents, sessions };
}

// Emails hello@ once per 30 days when a voucher trainer's 30-day spend passes
// the Unlimited price, so Josh can text them personally.
export async function maybeNotifyUpsell(record: any, store: any): Promise<void> {
  if (record.membershipStatus === "active") return;
  const last = record.unlimitedUpsellNotifiedAt || 0;
  if (Date.now() - last < 30 * 24 * 60 * 60 * 1000) return;
  const { cents, sessions } = await trainerSpendLast30Days(record.email);
  if (cents < UNLIMITED_BASE_CENTS) return;

  record.unlimitedUpsellNotifiedAt = Date.now();
  await store.setJSON(record.email, record);

  const apiKey = env("RESEND_API_KEY");
  if (!apiKey) return;
  const from = env("RESEND_FROM") || "" + (env("BUSINESS_NAME") || "our gym") + " Website <onboarding@resend.dev>";
  const spent = (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const saved = ((cents - UNLIMITED_BASE_CENTS) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to: [(env("SUPPORT_EMAIL") || "")],
        subject: `Unlimited upsell: ${record.name || record.email} spent ${spent} in 30 days`,
        text: `${record.name || record.email} (${record.email}) has paid ${spent} for${sessions ? ` ${sessions}` : ""} sessions in the last 30 days.\n\nUnlimited ($1,100/mo) would have saved them about ${saved}. Send them a personal text.`,
      }),
    });
  } catch {}
}
