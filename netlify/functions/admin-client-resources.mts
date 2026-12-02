import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";
import { getAdminSessionFromRequest, json } from "./_lib/auth.mts";
import type { Config } from "@netlify/functions";

// Admin-only. Manage the PDF resources shown in the Client Portal.
// GET                                   -> { resources: [...] }
// POST {title, description, filename, dataBase64, order?, replaceId?}
//                                       -> upload a new PDF (or replace an existing one's file)
// PATCH {id, title?, description?, order?} -> edit details
// DELETE {id}                           -> remove
const STORE = "client-resources";
const INDEX_KEY = "_index";
const MAX_BYTES = 4 * 1024 * 1024; // keeps uploads under Netlify's request size limit

const clean = (v: any, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export default async (req: Request) => {
  const admin = getAdminSessionFromRequest(req);
  if (!admin?.email) return json({ error: "Not signed in." }, { status: 401 });

  const store = getStore({ name: STORE, consistency: "strong" });
  const index: any[] = ((await store.get(INDEX_KEY, { type: "json" })) as any[]) || [];
  const sorted = () => index.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || 0) - (b.createdAt || 0));

  if (req.method === "GET") return json({ resources: sorted() });

  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Invalid request." }, { status: 400 }); }

  if (req.method === "POST") {
    const raw = typeof b?.dataBase64 === "string" ? b.dataBase64.replace(/^data:[^,]*,/, "") : "";
    if (!raw) return json({ error: "Choose a PDF to upload." }, { status: 400 });
    const bytes = Buffer.from(raw, "base64");
    if (bytes.length > MAX_BYTES) return json({ error: "File is too large (max 4 MB). Export a smaller PDF and try again." }, { status: 413 });
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return json({ error: "Only PDF files can be uploaded." }, { status: 400 });

    const existing = b?.replaceId ? index.find((r) => r.id === b.replaceId) : null;
    const title = clean(b?.title, 120) || existing?.title;
    if (!title) return json({ error: "Add a title." }, { status: 400 });
    const id = existing?.id || crypto.randomUUID();
    await store.set(`file:${id}`, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const meta = {
      id, title,
      description: clean(b?.description, 300) || existing?.description || "",
      filename: clean(b?.filename, 120) || existing?.filename || "apollo-resource.pdf",
      contentType: "application/pdf",
      sizeBytes: bytes.length,
      order: typeof b?.order === "number" ? b.order : existing?.order ?? index.length,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
      uploadedBy: admin.email,
    };
    const next = existing ? index.map((r) => (r.id === id ? meta : r)) : [...index, meta];
    await store.setJSON(INDEX_KEY, next);
    return json({ ok: true, resource: meta });
  }

  if (req.method === "PATCH") {
    const r = index.find((x) => x.id === b?.id);
    if (!r) return json({ error: "Not found." }, { status: 404 });
    if (typeof b.title === "string" && b.title.trim()) r.title = clean(b.title, 120);
    if (typeof b.description === "string") r.description = clean(b.description, 300);
    if (typeof b.order === "number") r.order = b.order;
    r.updatedAt = Date.now();
    await store.setJSON(INDEX_KEY, index);
    return json({ ok: true, resource: r });
  }

  if (req.method === "DELETE") {
    if (!index.some((x) => x.id === b?.id)) return json({ error: "Not found." }, { status: 404 });
    await store.delete(`file:${b.id}`);
    await store.setJSON(INDEX_KEY, index.filter((x) => x.id !== b.id));
    return json({ ok: true });
  }

  return new Response("Method not allowed", { status: 405 });
};

export const config: Config = { path: "/api/admin/client-resources" };
