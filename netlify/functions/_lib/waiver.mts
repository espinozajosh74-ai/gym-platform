import { env as env } from "./secrets.mts";
import { getStore } from "@netlify/blobs";

// ============================================================================
// DRAFT LEGAL TEXT — NOT REVIEWED BY AN ATTORNEY.
// This is a reasonable starting point modeled on standard fitness/wellness
// liability waivers, but liability releases are state-specific and
// service-specific (cold plunge and sauna carry different real medical risks
// than resistance training). Before this is relied on for a single real
// transaction, have a California-licensed attorney review it — specifically:
// whether a clickwrap checkbox (vs. a physical/typed signature) is sufficient
// for a liability release under California law, whether the assumption-of-risk
// language holds up against CA's general disfavor of exculpatory clauses in
// consumer contracts, and whether minors need a separate parental-consent
// flow (this draft assumes adult participants only — there's no age gate).
// ============================================================================

export const WAIVER_VERSION = "2026-08-10-v2";

export const WAIVER_TITLE = "Release of Liability, Waiver of Claims, and Assumption of Risk";

// v2 change: corrected "Released Parties" and added Section 2 to accurately
// reflect that personal trainers operate at our gym as independent
// contractors — NOT as our gym employees or agents. our gym leases
// facility time/access to trainers (billed as session vouchers) rather than
// employing them to deliver training. Calling trainers "employees" or
// "agents" in a liability release when they're actually independent
// contractors is a real legal problem, not just imprecise wording — it can
// misstate who is actually responsible for the training instruction itself
// versus the premises/equipment, and California law treats those two
// liability postures very differently. This still needs attorney review
// (see the block above) — flagging in particular: whether our gym should
// also require each contractor trainer to carry their own liability
// insurance and have their own clients sign a separate waiver naming the
// trainer, and whether our gym's contractor agreements with trainers
// contain indemnification language protecting our gym from claims
// arising out of a trainer's own instruction. Bumping the version means
// everyone who accepted v1 will be asked to accept v2.
export const WAIVER_TEXT = `This Release of Liability, Waiver of Claims, and Assumption of Risk ("Waiver") is entered into by the undersigned participant ("Participant") in favor of Catalyst Fitness LLC, doing business as ${env("BUSINESS_NAME") || "our gym"} ("${env("BUSINESS_NAME") || "our gym"}"), and its owners and employees (collectively, "Released Parties"), in connection with Participant's use of ${env("BUSINESS_NAME") || "our gym"}'s facilities and services, including but not limited to personal training, group training, cold plunge / cold water immersion, sauna, and any other service purchased through ${env("BUSINESS_NAME") || "our gym"} (collectively, the "Services").

1. Independent Contractor Trainers. Participant understands and acknowledges that personal trainers providing services at ${env("BUSINESS_NAME") || "our gym"} are independent contractors, and are not employees or agents of Catalyst Fitness LLC. ${env("BUSINESS_NAME") || "our gym"} provides facility access and equipment for training sessions; the training instruction itself is provided by the independent contractor trainer, who is solely responsible for their own coaching methods, program design, and conduct during a session. This Waiver releases the Released Parties (${env("BUSINESS_NAME") || "our gym"} and its owners and employees) as described in Section 3 below; it does not, by itself, release any individual independent contractor trainer, who may require a separate waiver or agreement directly with Participant.

2. Assumption of Risk. Participant understands that physical exercise and the Services carry inherent risks, including but not limited to muscle strains, sprains, joint injuries, and cardiovascular events during personal or group training; and cold shock response, changes in blood pressure and heart rate, hyperventilation, dizziness, numbness, and hypothermia during cold plunge / cold water immersion; and dehydration, heat exhaustion, heat stroke, and burns during sauna use. Participant voluntarily assumes all risks of injury, illness, or death that may result from participation in the Services, whether or not caused by the negligence of the Released Parties, to the fullest extent permitted by California law.

3. Health Acknowledgment. Participant represents that they are in good health and physically able to participate in the Services, and that they have no medical condition that would make participation unsafe. Participant is strongly encouraged to consult a physician before beginning any exercise program or using cold plunge or sauna services, particularly if Participant is pregnant, or has a heart condition, high or low blood pressure, a seizure disorder, Raynaud's syndrome, cold urticaria, or any condition affecting circulation or temperature regulation. Cold plunge and sauna services are not recommended without medical clearance for these conditions.

4. Release of Liability. To the fullest extent permitted by California law, Participant releases, waives, and discharges the Released Parties from any and all liability, claims, demands, or causes of action arising out of Participant's use of the Services or ${env("BUSINESS_NAME") || "our gym"}'s facilities, including claims based on the ordinary negligence of the Released Parties. This release does not apply to injury caused by the gross negligence or willful misconduct of the Released Parties, or to any other liability that cannot be released as a matter of California law. This release does not, by itself, extend to an independent contractor trainer's own instruction — see Section 1.

5. Indemnification. Participant agrees to indemnify and hold harmless the Released Parties from any loss, liability, damage, or cost arising out of Participant's use of the Services.

6. Duration. This Waiver applies to Participant's use of the Services on the date of acceptance and to all future visits and Services at ${env("BUSINESS_NAME") || "our gym"} unless Participant revokes it in writing.

7. Electronic Signature. Participant's acceptance of this Waiver by checking the acceptance box constitutes a legally binding electronic signature, to the same extent as a handwritten signature, and Participant agrees this acceptance may be relied upon as such.

8. Governing Law; Severability. This Waiver is governed by the laws of the State of California. If any provision of this Waiver is found unenforceable, the remaining provisions remain in full force and effect.

By checking the box below, Participant confirms they are at least 18 years old, have read and understood this Waiver in full, and voluntarily agree to its terms.`;

export type WaiverAcceptance = {
  email: string;
  name: string;
  waiverVersion: string;
  acceptedAt: number;
  context: string; // e.g. "cold_plunge_membership", "cold_plunge_onetime", "training_membership"
  ip: string | null;
};

const WAIVERS_STORE = "waivers";

// Best-effort IP capture for the acceptance record. Netlify sets this header
// on functions traffic; if it's ever missing (local dev, a proxy change) we
// just record null rather than failing the whole acceptance.
export function getClientIp(req: Request): string | null {
  const fwd = req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for");
  if (!fwd) return null;
  return fwd.split(",")[0].trim();
}

export async function recordWaiverAcceptance(req: Request, email: string, name: string, context: string): Promise<WaiverAcceptance> {
  const store = getStore({ name: WAIVERS_STORE, consistency: "strong" });
  const acceptance: WaiverAcceptance = {
    email: email.trim().toLowerCase(),
    name,
    waiverVersion: WAIVER_VERSION,
    acceptedAt: Date.now(),
    context,
    ip: getClientIp(req),
  };
  // Keyed by email + timestamp so re-accepting (e.g. a future waiver version,
  // or accepting again for a different service) never overwrites the prior
  // record — every acceptance is kept as its own piece of evidence.
  const key = `${acceptance.email}__${acceptance.acceptedAt}`;
  await store.setJSON(key, acceptance);
  return acceptance;
}

// Has this email accepted the CURRENT waiver version at all, for any
// service? Used to skip re-showing the waiver to someone who already
// accepted it minutes ago in the same checkout session (e.g. accepted while
// joining Cold Plunge, now also joining Training Membership). Does NOT skip
// across app updates — a new WAIVER_VERSION means everyone re-accepts.
export async function hasAcceptedCurrentWaiver(email: string): Promise<boolean> {
  const store = getStore({ name: WAIVERS_STORE, consistency: "strong" });
  const { blobs } = await store.list({ prefix: `${email.trim().toLowerCase()}__` });
  for (const b of blobs) {
    const record = await store.get(b.key, { type: "json" });
    if (record?.waiverVersion === WAIVER_VERSION) return true;
  }
  return false;
}
