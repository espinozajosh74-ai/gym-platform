import { env as env } from "./_lib/secrets.mts";
import { getAdminSessionFromRequest, getSessionFromRequest } from "./_lib/auth.mts";
import { esc, findBySlug, photos, profiles, publicView } from "./_lib/trainerProfiles.mts";
import type { Config, Context } from "@netlify/functions";

// Public trainer pages, built from approved profiles (no deploy needed per trainer).
//   /trainers         -> directory: our gym coaches (staff) first, then independent trainers
//   /trainers/<slug>  -> one trainer's page. ?preview=1 shows the unapproved draft to Admin or that trainer.
// Independent pages say so at the top and in the footer (California contractor rules):
// the trainer is an independent business that rents space at our gym.
const SITE = "" + (env("URL") || "") + "";

function shell(title: string, description: string, body: string, opts: { noindex?: boolean; canonical?: string } = {}) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>${esc(title)}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${esc(description)}">${opts.noindex ? '<meta name="robots" content="noindex, nofollow">' : ""}
${opts.canonical ? `<link rel="canonical" href="${esc(opts.canonical)}">` : ""}
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>
:root{--bg:#0B0E14;--surface:#171B24;--surface-2:#1E2330;--border:#2A3040;--text:#F5F6F8;--muted:#9AA3B2;--gold:#C6A15B}
*{box-sizing:border-box;margin:0;padding:0}body{background:var(--bg);color:var(--text);font-family:'Inter',-apple-system,sans-serif;line-height:1.55}
a{color:inherit;text-decoration:none}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:22px 44px;border-bottom:1px solid var(--border);flex-wrap:wrap}
.logo{font-weight:800;letter-spacing:3px;font-size:15px}.top nav{display:flex;gap:18px;font-size:13.5px;color:var(--muted);flex-wrap:wrap}
.wrap{max-width:1040px;margin:0 auto;padding:40px 44px 60px}
@media(max-width:640px){.top{padding:18px 16px}.wrap{padding:28px 16px 48px}}
.eyebrow{font-size:12px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:var(--gold);margin-bottom:10px}
h1{font-size:clamp(26px,4vw,36px);font-weight:800;line-height:1.15;margin-bottom:8px;text-wrap:balance}
h2{font-size:20px;font-weight:800;margin-bottom:12px}
.muted{color:var(--muted)}.small{font-size:13.5px}
.badge{display:inline-block;font-size:12px;font-weight:700;border-radius:999px;padding:4px 12px;border:1px solid var(--border);color:var(--muted);margin-bottom:14px}
.badge.staff{border-color:var(--gold);color:var(--gold)}
.hero{display:grid;grid-template-columns:260px 1fr;gap:34px;align-items:start;margin-bottom:34px}
@media(max-width:760px){.hero{grid-template-columns:1fr}}
.headshot{width:100%;max-width:260px;aspect-ratio:4/5;object-fit:cover;border-radius:16px;border:1px solid var(--border);background:var(--surface)}
.tags{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}.tag{font-size:13px;border:1px solid var(--border);border-radius:999px;padding:4px 12px;color:#DDE2EA}
.grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:24px}
@media(max-width:860px){.grid{grid-template-columns:1fr}}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:24px;min-width:0}
.facts{display:grid;gap:10px;font-size:14px}.facts b{display:block;font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);font-weight:700}
.photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;margin-top:20px}
.photos img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:12px;border:1px solid var(--border)}
blockquote{border-left:3px solid var(--gold);padding:4px 0 4px 14px;margin:14px 0;color:#DDE2EA}blockquote cite{display:block;font-style:normal;color:var(--muted);font-size:13px;margin-top:6px}
.links{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}.links a{font-size:13.5px;color:var(--gold);font-weight:600}
label{display:block;font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;margin:14px 0 6px}
input,textarea,select{width:100%;background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:12px 14px;color:var(--text);font:inherit;font-size:14px}textarea{min-height:84px;resize:vertical}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:13px 22px;border-radius:999px;font-weight:700;font-size:14px;cursor:pointer;border:1px solid transparent;font-family:inherit}
.btn-primary{background:var(--gold);color:#181103}.btn-outline{border-color:var(--border);color:var(--text);background:transparent}.btn-block{width:100%;margin-top:18px}
.cta{display:grid;gap:10px;margin-top:6px}
.msg{font-size:13.5px;margin-top:12px;display:none}.msg.ok{color:#5FCF9C}.msg.err{color:#F0A0A0}
.disclaimer{margin-top:34px;padding-top:18px;border-top:1px solid var(--border);font-size:12.5px;color:var(--muted);max-width:760px}
.preview{background:#3A2E12;color:#F3D9A0;text-align:center;font-size:13px;font-weight:600;padding:8px 16px}
.list{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:18px;margin-top:16px}
.tcard{background:var(--surface);border:1px solid var(--border);border-radius:16px;overflow:hidden;display:block}
.tcard img{width:100%;aspect-ratio:4/3;object-fit:cover;display:block;background:var(--surface-2)}
.tcard div{padding:16px}.tcard h3{font-size:16px;margin-bottom:4px}
.section{margin-top:40px}
a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--gold);outline-offset:2px}
</style><link rel="stylesheet" href="/ui.css"></head><body>
<div class="top"><a class="logo" href="/">${env("BUSINESS_NAME") || "OUR GYM"}</a><nav><a href="/trainers">Trainers</a><a href="/contact.html">Contact</a></nav></div>
${body}
<script src="/antispam.js" defer></script><script src="/tracking.js" defer></script>
</body></html>`;
}

const html = (s: string, status = 200) => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" } });

function requestForm(v: any) {
  const first = String(v.displayName || "").split(" ")[0];
  const staff = v.type === "staff";
  return `<form class="card" id="reqForm" novalidate>
<h2>${staff ? `Train with ${esc(first)}` : `Request a session with ${esc(first)}`}</h2>
<p class="muted small">${staff ? "Tell us a little about you and we'll reach out to set up a time." : `Your request goes straight to ${esc(first)}, who will contact you directly. ${env("BUSINESS_NAME") || "our gym"} also keeps a copy of your contact info.`}</p>
<label for="rqName">Name</label><input id="rqName" autocomplete="name" required>
<label for="rqEmail">Email</label><input id="rqEmail" type="email" autocomplete="email" required>
<label for="rqPhone">Mobile phone</label><input id="rqPhone" type="tel" autocomplete="tel" placeholder="(818) 555-0123" required>
<label for="rqGoal">What do you want help with?</label><textarea id="rqGoal" maxlength="800"></textarea>
<label for="rqWhen">Best times</label><select id="rqWhen"><option>Weekday mornings</option><option>Weekday midday</option><option>Weekday evenings</option><option>Saturdays</option><option>Flexible</option></select>
<button class="btn btn-primary btn-block" type="submit" id="rqBtn">Send Request</button>
<p class="msg" id="rqMsg"></p>
</form>
<script>
document.getElementById('reqForm').addEventListener('submit', async function(e){
  e.preventDefault();
  var m=document.getElementById('rqMsg'), b=document.getElementById('rqBtn');
  function fail(t){ m.textContent=t; m.className='msg err'; m.style.display='block'; }
  var name=document.getElementById('rqName').value.trim(), email=document.getElementById('rqEmail').value.trim(), phone=document.getElementById('rqPhone').value.trim();
  if(!name || email.indexOf('@')<1 || phone.replace(/\\D/g,'').length<10) return fail('Please enter your name, email and a 10-digit mobile number.');
  b.disabled=true; b.textContent='Sending…';
  try{
    var r=await fetch('/api/public/trainer-request',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({slug:${JSON.stringify(v.slug)},name:name,email:email,phone:phone,goal:document.getElementById('rqGoal').value,when:document.getElementById('rqWhen').value,_attr:window.apolloAttr||undefined})});
    var d=await r.json().catch(function(){return {};});
    if(!r.ok) throw new Error(d.error||'Could not send. Please try again.');
    document.getElementById('reqForm').innerHTML='<h2>Request sent</h2><p class="muted">'+(d.message||'Thanks! You will hear back soon.')+'</p>';
  }catch(err){ fail(err.message); b.disabled=false; b.textContent='Send Request'; }
});
</script>`;
}

function trainerPage(v: any, preview: boolean) {
  const staff = v.type === "staff";
  const first = String(v.displayName || "").split(" ")[0];
  const photo = (slot: string) => preview ? `/api/public/trainer-photo/${encodeURIComponent(v.slug)}/${slot}?preview=1` : `/api/public/trainer-photo/${encodeURIComponent(v.slug)}/${slot}`;
  const links = [
    v.instagram ? `<a href="https://instagram.com/${esc(v.instagram)}" target="_blank" rel="noopener">Instagram @${esc(v.instagram)}</a>` : "",
    v.website ? `<a href="${esc(v.website)}" target="_blank" rel="noopener">Website</a>` : "",
    v.tiktok ? `<a href="${esc(v.tiktok)}" target="_blank" rel="noopener">TikTok</a>` : "",
    v.youtube ? `<a href="${esc(v.youtube)}" target="_blank" rel="noopener">YouTube</a>` : "",
  ].filter(Boolean).join("");
  const action = (v.photos || []).filter((s: string) => s.startsWith("action-"));
  const body = `${preview ? '<div class="preview">Preview: this draft is not live yet.</div>' : ""}
<div class="wrap">
<a class="small muted" href="/trainers">&larr; All trainers</a>
<div class="hero" style="margin-top:18px">
  ${(v.photos || []).includes("headshot") ? `<img class="headshot" src="${photo("headshot")}" alt="${esc(v.displayName)}">` : '<div class="headshot"></div>'}
  <div>
    <span class="badge${staff ? " staff" : ""}">${staff ? "" + (env("BUSINESS_NAME") || "our gym") + " coach" : "Independent personal trainer · Trains at " + (env("BUSINESS_NAME") || "our gym") + ""}</span>
    <h1>${esc(v.displayName)}</h1>
    ${staff && v.title ? `<div class="muted" style="font-weight:600">${esc(v.title)}</div>` : ""}
    <p style="margin-top:14px;font-size:16px">${esc(v.shortBio)}</p>
    ${v.specialties?.length ? `<div class="tags">${v.specialties.map((s: string) => `<span class="tag">${esc(s)}</span>`).join("")}</div>` : ""}
    ${links ? `<div class="links">${links}</div>` : ""}
  </div>
</div>
<div class="grid">
  <div>
    ${v.about ? `<div class="card" style="margin-bottom:24px"><h2>About ${esc(first)}</h2><p style="white-space:pre-line">${esc(v.about)}</p></div>` : ""}
    <div class="card facts" style="margin-bottom:24px">
      ${v.bestFit ? `<div><b>Works best with</b>${esc(v.bestFit)}</div>` : ""}
      ${v.certifications ? `<div><b>Certifications</b>${esc(v.certifications)}</div>` : ""}
      ${v.yearsCoaching ? `<div><b>Experience</b>${esc(v.yearsCoaching)} years coaching</div>` : ""}
      ${v.availability ? `<div><b>Trains at ${env("BUSINESS_NAME") || "our gym"}</b>${esc(v.availability)}</div>` : ""}
      ${v.languages ? `<div><b>Languages</b>${esc(v.languages)}</div>` : ""}
    </div>
    ${v.testimonials?.length ? `<div class="card"><h2>What clients say</h2>${v.testimonials.map((t: any) => `<blockquote>${esc(t.quote)}<cite>${esc(t.by)}</cite></blockquote>`).join("")}</div>` : ""}
    ${action.length ? `<div class="photos">${action.map((s: string) => `<img src="${photo(s)}" alt="${esc(first)} coaching at ${env("BUSINESS_NAME") || "our gym"}" loading="lazy">`).join("")}</div>` : ""}
  </div>
  <div>
    ${requestForm(v)}
    ${staff ? `<div class="card cta" style="margin-top:18px"><h2 style="margin-bottom:4px">New to ${env("BUSINESS_NAME") || "our gym"}?</h2>
      
      </div>` : ""}
  </div>
</div>
${staff ? "" : `<p class="disclaimer">${esc(v.displayName)} is an independent personal trainer who rents training space at ${env("BUSINESS_NAME") || "our gym"}. ${esc(first)} runs their own business and sets their own services, schedule, pricing and policies. ${env("BUSINESS_NAME") || "our gym"} does not employ ${esc(first)} or provide or guarantee their training services. Session requests go directly to ${esc(first)}; ${env("BUSINESS_NAME") || "our gym"} keeps a record of the contact details.</p>`}
</div>`;
  return shell(
    staff ? `${v.displayName}, ${v.title || "Coach"} | ${env("BUSINESS_NAME") || "our gym"}` : `${v.displayName}, Independent Personal Trainer | Trains at ${env("BUSINESS_NAME") || "our gym"},`,
    v.shortBio || `${v.displayName} at ${env("BUSINESS_NAME") || "our gym"}.`,
    body, { noindex: preview, canonical: `${SITE}/trainers/${v.slug}` },
  );
}

async function directory() {
  const store = profiles();
  const { blobs } = await store.list();
  const staff: any[] = [], independent: any[] = [];
  for (const b of blobs) {
    if (b.key.startsWith("slug:")) continue;
    const p: any = await store.get(b.key, { type: "json" });
    if (!p?.published || !p.slug) continue;
    const v = publicView(p);
    (v.type === "staff" ? staff : independent).push(v);
  }
  const byName = (a: any, b: any) => String(a.displayName).localeCompare(String(b.displayName));
  staff.sort(byName); independent.sort(byName);
  const card = (v: any) => `<a class="tcard" href="/trainers/${esc(v.slug)}">
    ${(v.photos || []).includes("headshot") ? `<img src="/api/public/trainer-photo/${esc(v.slug)}/headshot" alt="${esc(v.displayName)}" loading="lazy">` : "<img alt=\"\">"}
    <div><h3>${esc(v.displayName)}</h3><div class="muted small">${v.type === "staff" ? esc(v.title || "" + (env("BUSINESS_NAME") || "our gym") + " coach") : "Independent personal trainer"}</div>
    ${v.specialties?.length ? `<div class="muted small" style="margin-top:8px">${esc(v.specialties.slice(0, 3).join(" · "))}</div>` : ""}</div></a>`;
  const body = `<div class="wrap">
<div class="eyebrow">${env("BUSINESS_NAME") || "our gym"}</div>
<h1>Trainers</h1>
<p class="muted" style="max-width:640px">Train with ${env("BUSINESS_NAME") || "our gym"}'s coaches, or with one of the independent personal trainers who train their own clients at ${env("BUSINESS_NAME") || "our gym"}.</p>
${staff.length ? `<div class="section"><h2>${env("BUSINESS_NAME") || "our gym"} coaches</h2><div class="list">${staff.map(card).join("")}</div></div>` : ""}
${independent.length ? `<div class="section"><h2>Independent trainers at ${env("BUSINESS_NAME") || "our gym"}</h2><p class="muted small" style="max-width:700px">These trainers run their own businesses and rent space at ${env("BUSINESS_NAME") || "our gym"}. They set their own services and prices, and requests go directly to them.</p><div class="list">${independent.map(card).join("")}</div></div>` : ""}
${!staff.length && !independent.length ? '<p class="muted" style="margin-top:24px">Trainer pages are coming soon.</p>' : ""}
</div>`;
  return shell("Trainers | " + (env("BUSINESS_NAME") || "our gym") + "", "Personal trainers and coaches at " + (env("BUSINESS_NAME") || "our gym") + ".", body, { canonical: `${SITE}/trainers` });
}

export default async (req: Request, context: Context) => {
  const slug = String(context.params?.slug || "").toLowerCase();
  if (!slug) return html(await directory());
  const found = await findBySlug(slug);
  const url = new URL(req.url);
  const wantsPreview = url.searchParams.get("preview") === "1";
  if (found && wantsPreview) {
    const admin = !!getAdminSessionFromRequest(req);
    const self = getSessionFromRequest(req)?.email?.toLowerCase() === found.email;
    if (admin || self) {
      const p = found.profile;
      const draftView = publicView({ ...p, published: p.draft, publishedType: p.pageType || "independent", publishedPhotos: ["headshot", "action-1", "action-2", "action-3"] });
      const ph = photos();
      const have: string[] = [];
      for (const s of draftView.photos) if (await ph.getMetadata(`${found.email}/${s}`)) have.push(s);
      return new Response(trainerPage({ ...draftView, photos: have }, true), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" } });
    }
  }
  if (!found?.profile?.published) {
    return html(shell("Trainer not found | " + (env("BUSINESS_NAME") || "our gym") + "", "Trainer not found.", '<div class="wrap"><h1>Trainer not found</h1><p class="muted">This page isn\'t available. <a href="/trainers" style="color:var(--gold)">See all trainers</a>.</p></div>', { noindex: true }), 404);
  }
  return html(trainerPage(publicView(found.profile), false));
};

export const config: Config = { path: ["/trainers", "/trainers/:slug"] };
