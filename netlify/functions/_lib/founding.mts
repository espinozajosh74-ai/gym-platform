import { getStore } from "@netlify/blobs";

// Founding offers (scarcity + price lock).
//   smallGroup: first 20 Longevity Lab members. Their monthly rate is locked
//               for at least 12 months even if prices rise for new members.
//   trainer:    first 5 Unlimited Trainer members pay $950/mo (instead of
//               $1,100) for their first 12 months, via a Stripe coupon that
//               expires on its own after 12 billing months.
export const FOUNDING_SMALL_GROUP_SPOTS = 20;
export const FOUNDING_TRAINER_SPOTS = 5;
export const FOUNDING_TRAINER_AMOUNT_CENTS = 95000;
export const FOUNDING_MONTHS = 12;

export type FoundingKind = "smallGroup" | "trainer";

function store() {
  return getStore({ name: "founding-members", consistency: "strong" });
}

function totalFor(kind: FoundingKind) {
  return kind === "trainer" ? FOUNDING_TRAINER_SPOTS : FOUNDING_SMALL_GROUP_SPOTS;
}

export async function foundingList(kind: FoundingKind): Promise<string[]> {
  return ((await store().get(kind, { type: "json" })) as string[] | null) || [];
}

export async function foundingSpotsLeft(kind: FoundingKind): Promise<number> {
  return Math.max(0, totalFor(kind) - (await foundingList(kind)).length);
}

// True if this email already holds a spot or one is still open.
export async function isFoundingEligible(kind: FoundingKind, email: string): Promise<boolean> {
  const list = await foundingList(kind);
  return list.includes(email.toLowerCase()) || list.length < totalFor(kind);
}

// Claims a spot after a successful payment. Returns true if this email holds
// a founding spot (new or existing), false if they're all taken.
export async function claimFoundingSpot(kind: FoundingKind, email: string): Promise<boolean> {
  const e = email.toLowerCase();
  const list = await foundingList(kind);
  if (list.includes(e)) return true;
  if (list.length >= totalFor(kind)) return false;
  list.push(e);
  await store().setJSON(kind, list);
  return true;
}
