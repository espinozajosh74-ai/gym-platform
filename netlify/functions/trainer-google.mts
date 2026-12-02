import { getSessionFromRequest, signSession, verifySession, json } from "./_lib/auth.mts";
import {
  googleConfigured, buildAuthUrl, exchangeCode, googleUserEmail, revokeToken,
  gstore, accessTokenFor, syncTrainer, fetchBusy, removeAllApolloEvents,
} from "./_lib/googleCal.mts";
import type { Config } from "@netlify/functions";

// All trainer-facing Google Calendar endpoints under /api/trainers/google/*:
//   GET  connect     send the trainer to Google's consent screen
//   GET  callback    Google sends them back here with a code
//   GET  status      is Google connected?
//   POST sync        push our gym sessions into Google now
//   GET  busy        the trainer's other Google events (from, to in ms)
//   POST disconnect  remove the link (and our gym's events from their calendar)
const redirect = (to: string) => new Response(null, { status: 302, headers: { Location: to } });

export default async (req: Request) => {
  const url = new URL(req.url);
  const action = url.pathname.replace(/\/+$/, "").split("/").pop();

  if (action === "callback") {
    if (req.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const fail = (why: string) => redirect("/trainer-schedule.html?google=" + why);
    if (url.searchParams.get("error")) return fail("denied");
    const state = verifySession(url.searchParams.get("state") || "");
    const code = url.searchParams.get("code");
    if (!state || state.purpose !== "gcal" || !state.sub || !code) return fail("error");
    const { ok, data } = await exchangeCode(code);
    if (!ok || !data?.access_token) return fail("error");
    const store = gstore();
    const existing: any = await store.get(state.sub, { type: "json" });
    const refreshToken = data.refresh_token || existing?.refreshToken;
    if (!refreshToken) return fail("error");
    const googleEmail = await googleUserEmail(data.access_token);
    await store.setJSON(state.sub, {
      refreshToken,
      googleEmail,
      connectedAt: Date.now(),
      lastSyncAt: null,
      lastError: null,
      needsReconnect: false,
    });
    try {
      await syncTrainer(state.sub);
    } catch {
      // the page triggers another sync on load
    }
    return fail("connected");
  }

  const session = getSessionFromRequest(req);
  if (!session?.email) {
    if (action === "connect") return redirect("/trainer-portal.html");
    return json({ error: "Not signed in." }, { status: 401 });
  }
  const email = session.email;

  if (action === "connect") {
    if (!googleConfigured()) return redirect("/trainer-schedule.html?google=notconfigured");
    const state = signSession({ sub: email, purpose: "gcal" }, 600);
    return redirect(buildAuthUrl(state));
  }

  if (action === "status") {
    const rec: any = await gstore().get(email, { type: "json" });
    return json({
      configured: googleConfigured(),
      connected: !!rec?.refreshToken,
      googleEmail: rec?.googleEmail || null,
      lastSyncAt: rec?.lastSyncAt || null,
      needsReconnect: !!rec?.needsReconnect,
    });
  }

  if (action === "sync") {
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const r = await syncTrainer(email);
    return json(r, { status: r.synced || r.reason === "not_connected" ? 200 : 400 });
  }

  if (action === "busy") {
    const from = Number(url.searchParams.get("from"));
    const to = Number(url.searchParams.get("to"));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 100 * 24 * 3600 * 1000) {
      return json({ error: "Invalid range." }, { status: 400 });
    }
    const r: any = await fetchBusy(email, from, to);
    if (r.error) return json({ events: [], error: r.error });
    return json({ events: r.events });
  }

  if (action === "disconnect") {
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const store = gstore();
    const rec: any = await store.get(email, { type: "json" });
    if (rec?.refreshToken) {
      const at = await accessTokenFor(email);
      if (at.token) await removeAllApolloEvents(email, at.token).catch(() => {});
      await revokeToken(rec.refreshToken);
    }
    await store.delete(email);
    return json({ ok: true });
  }

  return json({ error: "Not found." }, { status: 404 });
};

export const config: Config = { path: "/api/trainers/google/*" };
