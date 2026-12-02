import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, json } from "./_lib/auth.mts";
import { VOUCHER_PACKAGES } from "./_lib/stripe.mts";
import type { Config } from "@netlify/functions";

// Trainer-only. Lets a trainer choose a voucher package to auto-purchase the
// moment their balance would otherwise hit 0 and fall back to the pricier
// pay-as-you-go overage rate — the purchase itself happens inside
// billSession() in _lib/sessions.mts, which reads trainer.autoRepurchasePackage
// at the exact moment a session needs billing and the balance is empty. This
// endpoint only reads/writes that one preference field.
//
// GET returns the current choice (or null if auto-repurchase is off). POST
// sets it — the Vouchers page calls POST the instant the dropdown changes,
// with no separate "Save" step, so a trainer can turn it on, switch package
// sizes, or turn it back off in one click at any time.
export default async (req: Request) => {
  const session = getSessionFromRequest(req);
  if (!session?.email) return json({ error: "Not signed in." }, { status: 401 });

  // Strong consistency: same reasoning as everywhere else this app reads a
  // trainer record right before or after a write to it (see
  // _lib/billing.mts) — an eventually-consistent read could serve a stale
  // copy right after this same trainer's own prior save.
  const store = getStore({ name: "trainers", consistency: "strong" });

  if (req.method === "GET") {
    const record = await store.get(session.email, { type: "json" });
    if (!record) return json({ error: "Not signed in." }, { status: 401 });
    return json({ autoRepurchasePackage: record.autoRepurchasePackage ?? null });
  }

  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }

  // `package` is either one of the VOUCHER_PACKAGES keys ("6"/"12"/"24") or
  // null to turn auto-repurchase off.
  const pkg = body?.package ?? null;
  if (pkg !== null && !VOUCHER_PACKAGES[pkg]) {
    return json({ error: "Unknown voucher package." }, { status: 400 });
  }

  const record = await store.get(session.email, { type: "json" });
  if (!record) return json({ error: "Not signed in." }, { status: 401 });

  record.autoRepurchasePackage = pkg;
  await store.setJSON(session.email, record);

  return json({ ok: true, autoRepurchasePackage: pkg });
};

export const config: Config = { path: "/api/trainers/auto-repurchase" };
