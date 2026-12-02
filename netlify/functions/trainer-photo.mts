import { getAdminSessionFromRequest, getSessionFromRequest } from "./_lib/auth.mts";
import { PHOTO_SLOTS, findBySlug, photos } from "./_lib/trainerProfiles.mts";
import type { Config, Context } from "@netlify/functions";

// Public photos for /trainers pages: only photos our gym has approved (copied to "pub/<slug>/<slot>").
// ?preview=1 serves the trainer's draft photo to Admin or that trainer, for the preview page.
export default async (req: Request, context: Context) => {
  const slug = String(context.params?.slug || "").toLowerCase();
  const slot = String(context.params?.slot || "");
  if (!slug || !PHOTO_SLOTS.includes(slot)) return new Response("Not found", { status: 404 });
  const store = photos();

  if (new URL(req.url).searchParams.get("preview") === "1") {
    const found = await findBySlug(slug);
    const allowed = found && (getAdminSessionFromRequest(req) || getSessionFromRequest(req)?.email?.toLowerCase() === found.email);
    if (!allowed) return new Response("Not found", { status: 404 });
    const r = await store.getWithMetadata(`${found!.email}/${slot}`, { type: "arrayBuffer" });
    if (!r) return new Response("Not found", { status: 404 });
    return new Response(r.data as ArrayBuffer, { headers: { "content-type": String(r.metadata?.type || "image/jpeg"), "cache-control": "private, no-store" } });
  }

  const r = await store.getWithMetadata(`pub/${slug}/${slot}`, { type: "arrayBuffer" });
  if (!r) return new Response("Not found", { status: 404 });
  return new Response(r.data as ArrayBuffer, { headers: { "content-type": String(r.metadata?.type || "image/jpeg"), "cache-control": "public, max-age=300" } });
};

export const config: Config = { path: "/api/public/trainer-photo/:slug/:slot" };
