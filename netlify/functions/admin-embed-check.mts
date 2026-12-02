import { json } from "./_lib/auth.mts";
import { requireAccess } from "./_lib/roles.mts";
import type { Config } from "@netlify/functions";

// Fetches the page the owner pasted the snippet into and reports whether it is there.
export default async (req: Request) => {
  const a = await requireAccess(req, "settings"); if (a instanceof Response) return a;
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let b: any; try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }
  let u: URL; try { u = new URL(String(b.url || "")); } catch { return json({ error: "Enter a full address like https://yourgym.com/book." }, { status: 400 }); }
  if (u.protocol !== "https:") return json({ error: "Use an https:// address." }, { status: 400 });
  const h = u.hostname;
  if (h === "localhost" || /^(\d{1,3}\.){3}\d{1,3}$/.test(h) || h.includes(":") || !h.includes(".")) return json({ error: "Enter your public website address." }, { status: 400 });
  try {
    const r = await fetch(u.toString(), { redirect: "follow", headers: { "user-agent": "GymSetupCheck/1.0" }, signal: AbortSignal.timeout(8000) });
    const html = (await r.text()).slice(0, 2_000_000);
    const origin = new URL(req.url).origin;
    const found = html.includes(origin + "/widget.js") || html.includes("widget.js") && html.includes("apollo-booking");
    return json({ found, message: found ? "Found it. Your booking calendar is on that page." : r.ok ? "The page loads, but the snippet isn't on it yet. Some site builders only show custom code after you publish." : `That page returned an error (${r.status}).` });
  } catch { return json({ found: false, message: "Couldn't open that page. Check the address and that the page is published." }); }
};
export const config: Config = { path: "/api/admin/embed-check" };
