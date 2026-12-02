import { getStore } from "@netlify/blobs";
import { getClientSessionFromRequest, getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Client-only resources (PDF guides) for the Client Portal.
// GET /api/clients/resources            -> { resources: [{id, title, description, sizeBytes}] }
// GET /api/clients/resources/file?id=x  -> the PDF itself
// Both require a signed-in ACTIVE client (admins may also open files to
// preview them). Files live in the private "client-resources" Blobs store,
// uploaded from Admin -> Client Resources, so they are never public URLs.
const RESOURCES_STORE = "client-resources";
const INDEX_KEY = "_index";

async function signedIn(req: Request): Promise<boolean> {
  const admin = getAdminSessionFromRequest(req);
  if (admin?.email) return true;
  const session = getClientSessionFromRequest(req);
  if (!session?.email) return false;
  const client: any = await getStore({ name: "clients", consistency: "strong" }).get(session.email, { type: "json" });
  return !!client && client.status === "active";
}

export default async (req: Request) => {
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (!(await signedIn(req))) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore({ name: RESOURCES_STORE, consistency: "strong" });
  const index: any[] = ((await store.get(INDEX_KEY, { type: "json" })) as any[]) || [];
  const url = new URL(req.url);

  if (url.pathname.endsWith("/file")) {
    const id = url.searchParams.get("id") || "";
    const meta = index.find((r) => r.id === id);
    if (!meta) return new Response("Not found", { status: 404 });
    const data = await store.get(`file:${id}`, { type: "arrayBuffer" });
    if (!data) return new Response("Not found", { status: 404 });
    const filename = String(meta.filename || "apollo-resource.pdf").replace(/[^A-Za-z0-9._-]/g, "-");
    return new Response(data, {
      status: 200,
      headers: {
        "content-type": meta.contentType || "application/pdf",
        "content-disposition": `inline; filename="${filename}"`,
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex",
      },
    });
  }

  const resources = index
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || 0) - (b.createdAt || 0))
    .map((r) => ({ id: r.id, title: r.title, description: r.description || "", sizeBytes: r.sizeBytes || 0 }));
  return json({ resources });
};

export const config: Config = { path: ["/api/clients/resources", "/api/clients/resources/file"] };
