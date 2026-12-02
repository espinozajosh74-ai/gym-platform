declare const Netlify: any;

import { sendMetaEvent } from "./metaCapi.mts";
import { notifyTeam, saveToFeed, teamEmails, HELLO, ptTime } from "./notify.mts";
import { autoTextForLead } from "./quo.mts";
import { upsertPipelineLead } from "./pipeline.mts";
import { env } from "./secrets.mts";

// Website lead capture -> Google Sheet ("our gym Website Leads" in the
//  Google Drive).
//
// Every public form / checkout on the site calls logLead(). It POSTs the lead
// to a Google Apps Script web app bound to that sheet, which appends one row.
// Configured with two Netlify env vars:
// LEADS_SHEET_WEBHOOK_URL - the Apps Script web app /exec URL
// LEADS_SHEET_SECRET - shared secret the script checks
// If either is missing, logLead() is a silent no-op, so forms never break.
// Leads are ALSO still saved in Netlify Blobs by each form, so nothing is lost
// if Google is briefly unavailable.
//
// logLead() also emails a "new lead" alert to the team (see _lib/notify.mts
// for the recipient list), skipping recipients a form already emails itself.

export type Lead = {
  source: string; // e.g. "Contact form", "PT Intro ($199)"
  status?: string; // e.g. "New", "Checkout started", "Paid"
  name?: string;
  email?: string;
  phone?: string;
  interest?: string; // product / program / what they asked about
  details?: string; // free text: message, goals, preferred times, etc.
  amount?: string; // e.g. "$199.00"
  referredBy?: string;
  page?: string; // site page the lead came from
  receivedAt?: number; // ms epoch; defaults to now
  attr?: any; // _attr from tracking.js: utm_*, fbclid, fbp/fbc, eventId
  req?: Request; // lets Meta CAPI match IP + user agent
};

function config() {
  const url = env("LEADS_SHEET_WEBHOOK_URL");
  const secret = env("LEADS_SHEET_SECRET");
  return url && secret ? { url, secret } : null;
}

async function post(payload: any, timeoutMs: number): Promise<boolean> {
  const cfg = config();
  if (!cfg) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: cfg.secret, ...payload }),
      redirect: "follow",
      signal: controller.signal,
    });
    return res.ok;
  } catch (err) {
    console.error("Lead sheet logging failed:", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function toRow(lead: Lead) {
  return {
    receivedAt: lead.receivedAt || Date.now(),
    source: lead.source || "Website",
    status: lead.status || "New",
    name: lead.name || "",
    email: (lead.email || "").toLowerCase(),
    phone: lead.phone || "",
    interest: lead.interest || "",
    amount: lead.amount || "",
    details: (lead.details || "").slice(0, 3000),
    referredBy: lead.referredBy || "",
    page: lead.page || "",
  };
}

// Never throws. Waits at most ~6s so a slow Google response can't hang a form.
function clip(v: any, n = 60): string {
  return typeof v === "string" ? v.replace(/[|\n]/g, " ").trim().slice(0, n) : "";
}

function hostOf(u: string): string {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; }
}

// Short "where did this lead come from" label for the sheet, e.g.
// "src=facebook medium=paid campaign=longevity-lab ad=video-1".
export function attributionLabel(a: any): string {
  if (!a || typeof a !== "object") return "";
  const src = clip(a.utm_source) || (a.fbclid ? "facebook" : "") || (typeof a.referrer === "string" ? hostOf(a.referrer) : "");
  const parts = [`src=${src || "direct"}`];
  if (a.utm_medium) parts.push(`medium=${clip(a.utm_medium)}`);
  if (a.utm_campaign) parts.push(`campaign=${clip(a.utm_campaign)}`);
  if (a.utm_content) parts.push(`ad=${clip(a.utm_content)}`);
  return parts.join(" ");
}

// Same event the browser Pixel fires, sent server-side (Meta Conversions API).
function metaEventFor(lead: Lead, attr: any): Promise<void> {
  const status = (lead.status || "").toLowerCase();
  const eventName = status === "paid" ? "Purchase" : status === "checkout started" ? "InitiateCheckout" : "Lead";
  const value = parseFloat(String(lead.amount || "").replace(/[^0-9.]/g, ""));
  return sendMetaEvent({
    eventName,
    eventId: attr && typeof attr.eventId === "string" ? attr.eventId : undefined,
    email: lead.email, phone: lead.phone, firstName: lead.name,
    value: eventName === "Lead" || isNaN(value) ? undefined : value,
    contentName: lead.interest || lead.source,
    attr, req: lead.req,
  }).catch(() => {});
}

// ---- Team "new lead" alert ----
// Forms whose own handler already emails BOTH team addresses (no alert needed).
const EMAILS_TEAM_ITSELF = new Set(["Corporate wellness form", "6-Week Longevity Reset"]);
// Forms whose own handler already emails hello@ only (alert the rest of the team).
const EMAILS_HELLO_ITSELF = new Set(["Contact form", "Book Now request"]);

// Logged for our gym's records only: lead sheet + Admin feed, no team email.
// (Requests to independent trainers: the trainer handles them, not our gym.)
const LOG_ONLY = new Set(["Independent trainer request"]);

function alertRecipients(lead: Lead): string[] {
  if (LOG_ONLY.has(lead.source)) return [];
  const status = (lead.status || "").toLowerCase();
  // Those forms email the team for their "New" submissions only; checkout and
  // payment events for the same program (e.g. Reset checkout) still alert.
  if (EMAILS_TEAM_ITSELF.has(lead.source) && (status === "new" || status === "")) return [];
  const team = teamEmails();
  const helloAlreadyEmailed = EMAILS_HELLO_ITSELF.has(lead.source) || (lead.source === "PT Intro ($199)" && status === "paid");
  return helloAlreadyEmailed ? team.filter((e) => e !== HELLO) : team;
}

function leadAlert(lead: Lead, label: string): Promise<boolean> {
  const to = alertRecipients(lead);
  const status = (lead.status || "New").trim();
  const s = status.toLowerCase();
  const kind = s === "paid" ? "Paid" : s === "checkout started" ? "Checkout started" : s === "account created" ? "New account" : "New lead";
  const who = lead.name || lead.email || "someone";
  const lines = [
    `${kind}: ${lead.source}`,
    "",
    `Name: ${lead.name || "-"}`,
    `Email: ${lead.email || "-"}`,
    `Phone: ${lead.phone || "-"}`,
    lead.interest ? `Interested in: ${lead.interest}` : null,
    lead.amount ? `Amount: ${lead.amount}` : null,
    lead.referredBy ? `Referred by: ${lead.referredBy}` : null,
    lead.details ? `Details: ${lead.details.slice(0, 1500)}` : null,
    `Status: ${status}`,
    `Page: ${lead.page || "-"}${label ? ` (${label})` : ""}`,
    `Received: ${ptTime(lead.receivedAt || Date.now())}`,
    "",
    s === "checkout started"
      ? "They started checkout but may not have paid yet. If no 'Paid' alert follows, text them within the hour."
      : "Speed to lead: text them within 5 minutes (" + (env("BUSINESS_NAME") || "our gym") + " Team Playbook > 01 Sales > Lead Follow-Up Messages).",
    "All leads: " + (env("BUSINESS_NAME") || "our gym") + " Website Leads sheet in the  Google Drive.",
  ].filter((l) => l !== null);
  const subject = `[${env("BUSINESS_NAME") || "our gym"}] ${kind}: ${lead.source} - ${who}`;
  // The form already emailed the team itself: just add it to the Admin Dashboard feed.
  if (!to.length) return saveToFeed(subject, lines.join("\n")).then(() => false);
  return notifyTeam({ to, subject, text: lines.join("\n"), replyTo: lead.email });
}

export async function logLead(lead: Lead): Promise<void> {
  const attr = lead.attr && typeof lead.attr === "object" ? lead.attr : null;
  const label = attributionLabel(attr);
  const row = toRow({ ...lead, page: label ? `${lead.page || ""} | ${label}` : lead.page });
  await Promise.all([
    post({ rows: [row] }, 6000),
    metaEventFor(lead, attr),
    leadAlert(lead, label).catch(() => false),
    // Automated client texts through Quo: new lead, unfinished checkout, purchase (Admin -> Lead Texts).
    autoTextForLead(lead).catch(() => "error"),
    // Mirror into the Admin -> Pipeline board (never throws).
    upsertPipelineLead(lead),
  ]);
}

export async function logLeads(leads: Lead[]): Promise<boolean> {
  if (!leads.length) return true;
  return post({ rows: leads.map(toRow) }, 25000);
}

export function leadsConfigured(): boolean {
  return !!config();
}
