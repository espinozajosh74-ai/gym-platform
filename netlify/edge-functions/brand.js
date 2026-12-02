// Netlify Edge Function (white-label builds only). Puts the gym's own name into every HTML page on the server,
// so browser tabs, search results and link previews never show a placeholder or another brand.
// Script blocks are left alone; failures fall back to the untouched page.
let cache = { at: 0, b: null };

async function brandFor(url) {
  if (Date.now() - cache.at < 60000 && cache.b) return cache.b;
  try {
    const r = await fetch(new URL("/api/book/config", url), { headers: { accept: "application/json" } });
    const d = await r.json();
    if (d && d.business && d.business.name) cache = { at: Date.now(), b: d.business };
  } catch (e) { /* keep last known */ }
  return cache.b;
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function transform(html, b, host) {
  const full = esc(b.name), short = esc(b.shortName || b.name);
  const swap = (s) => s
    .replace(/support@gym\.invalid/g, esc(b.supportEmail || ""))
    .replace(/gym\.invalid/g, esc(host || ""))
    .replace(/Apollo Gym/g, full)
    .replace(/\bApollo\b/g, short)
    .replace(/\bAPOLLO\b/g, short.toUpperCase());
  return html.split(/(<script\b[\s\S]*?<\/script>)/i).map((part, i) => (i % 2 ? part : swap(part))).join("");
}

export default async (request, context) => {
  const res = await context.next();
  try {
    if (!(res.headers.get("content-type") || "").includes("text/html")) return res;
    const b = await brandFor(request.url);
    if (!b || !b.name || b.name === "Apollo Gym") return res;
    const html = await res.text();
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    return new Response(transform(html, b, new URL(request.url).host), { status: res.status, headers });
  } catch (e) { return res; }
};

export const config = { path: "/*", excludedPath: ["/api/*", "/icons/*", "/*.js", "/*.css", "/*.json", "/*.png", "/*.webmanifest"] };
