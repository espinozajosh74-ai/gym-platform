import { getStore } from "@netlify/blobs";
import { getSessionFromRequest, getClientSessionFromRequest } from "./auth.mts";

export type BillingActor = {
  kind: "trainer" | "client";
  email: string;
  store: ReturnType<typeof getStore>;
  record: any;
};

// Payment method saving, viewing, and charging are shared behavior between the
// Trainer Portal and Client Portal. This resolves whichever account (trainer or
// client) is actually signed in on the request, so the billing functions below
// don't need to be duplicated per role.
//
// `preferredRole`: pass this whenever the caller knows which portal the
// request came from (every real frontend call site does, and now sends
// `?as=trainer` or `?as=client`). When set, ONLY that role's session cookie
// is checked — the other is ignored entirely, even if present and valid.
//
// Why this matters: session cookies are scoped to the site's origin, not to
// a browser tab or portal page. Someone signed into both the Trainer Portal
// and Client Portal in the same browser (e.g. Josh testing both roles, or a
// trainer who's also a member) has BOTH cookies set at once. Without
// `preferredRole`, this function used to always resolve to the trainer
// session first — which meant billing actions taken from the Client Portal
// (viewing a payment method, canceling a membership) could silently act on
// the TRAINER's account instead of the client's. `start-membership` happened
// to catch this via its plan/role applicability check, but
// `cancel-membership` and `payment-method` had no such check and would have
// silently operated on the wrong account. Found during E2E testing 2026-08-10.
export async function resolveBillingActor(req: Request, preferredRole?: "trainer" | "client"): Promise<BillingActor | null> {
  // Strong consistency: every caller of this helper (buy-voucher,
  // start-membership, cancel-membership, set-default-payment-method) does a
  // read-modify-write on the trainer/client record right after this read.
  // Netlify Blobs' default eventual-consistency mode can serve a stale edge
  // copy here, which silently drops the previous write (e.g. a voucher
  // balance decrement from a session being billed moments earlier). See
  // sessions.mts's billSession() for the bug this was originally found in.
  if (preferredRole !== "client") {
    const trainerSession = getSessionFromRequest(req);
    if (trainerSession?.email) {
      const store = getStore({ name: "trainers", consistency: "strong" });
      const record = await store.get(trainerSession.email, { type: "json" });
      if (record) return { kind: "trainer", email: trainerSession.email, store, record };
    }
    if (preferredRole === "trainer") return null;
  }

  const clientSession = getClientSessionFromRequest(req);
  if (clientSession?.email) {
    const store = getStore({ name: "clients", consistency: "strong" });
    const record = await store.get(clientSession.email, { type: "json" });
    if (record) return { kind: "client", email: clientSession.email, store, record };
  }

  return null;
}

// Reads the `as=trainer|client` query param every real frontend call site
// now sends. Falls back to undefined (old trainer-first behavior) if it's
// missing or invalid, so this doesn't hard-break any call site that hasn't
// been updated yet.
export function getPreferredRole(req: Request): "trainer" | "client" | undefined {
  const value = new URL(req.url).searchParams.get("as");
  return value === "trainer" || value === "client" ? value : undefined;
}
