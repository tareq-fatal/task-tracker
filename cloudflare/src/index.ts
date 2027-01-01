// Task-Tracker auf Cloudflare. Aufbau, Einrichten, Weg zurück: README.md
//
// Dieser Worker ist der Pförtner: Alles von außen geht durch fetch(), der Container
// selbst hat keine öffentliche Adresse. Wer nicht angemeldet ist, kommt nur bis zur
// Anmeldeseite.

import type { Env } from "./env";
import { ohneDatenbank } from "../../src/lib/ki/oauth";
import { areaOf, cleanPath, innerHeaders, protect, wantsPage } from "./rules";
import { waitingPage } from "./waiting-page";

export { Storage } from "./storage";
export { Tracker } from "./tracker";

/** Anmeldung und Einladung sind kleine Formulare, mehr nimmt der Pförtner nicht an. */
const PUBLIC_BODY_MAX = 16 * 1024;

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    if (url.protocol === "http:" && url.hostname === env.HOST) {
      url.protocol = "https:";
      return Response.redirect(url.href, 301);
    }
    const res = await answer(req, url, env);
    const out = new Response(res.body, res);
    protect(out.headers, url.pathname);
    return out;
  },

  async scheduled(_controller, env): Promise<void> {
    await tracker(env).daily();
  },
} satisfies ExportedHandler<Env>;

async function answer(req: Request, url: URL, env: Env): Promise<Response> {
  const path = cleanPath(url.pathname);
  if (path === null) return plain(404);
  if (path === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n");

  // Die App spricht kein WebSocket, und Next.js 14 hat genau dort eine offene Lücke.
  if (req.headers.has("upgrade")) return plain(426);

  const ip = req.headers.get("cf-connecting-ip") ?? "unbekannt";
  if (!(await env.RATE_ALL.limit({ key: ip })).success) return plain(429);

  if (path === "/_tracker/wake" && req.method === "POST") {
    if (!(await env.RATE_WAKE.limit({ key: ip })).success) return plain(429);
    const state = await tracker(env).wakeUp().catch(interrupted);
    return Response.json(state ?? { ready: false }, { headers: { "cache-control": "no-store" } });
  }

  // Wie sich eine KI anmeldet, weiß der Pförtner selbst: Dafür muss niemand aufwachen.
  const known = ohneDatenbank(req, path, url.origin);
  if (known) return known;

  const area = areaOf(path, req.headers.get("authorization"));
  if (area === "blocked") return plain(404);
  const reading = req.method === "GET" || req.method === "HEAD";
  if (area === "asset" && !reading) return plain(405);
  if (area === "public" && !reading) {
    // Eine KI, die ihre Schlüssel erneuert, soll keinen Menschen beim Anmelden bremsen, und umgekehrt.
    const limit = path.startsWith("/api/verbinden/") ? env.RATE_TOKEN : env.RATE_LOGIN;
    if (!(await limit.limit({ key: ip })).success) return plain(429);
    const length = Number(req.headers.get("content-length") ?? NaN);
    if (!(length <= PUBLIC_BODY_MAX)) return plain(413);
  }

  const inner = new Request(req, {
    headers: innerHeaders(req.headers, url, ip, area),
    redirect: "manual", // Weiterleitungen der App gehen an den Browser
  });
  const res = await tracker(env).fetch(inner).catch(interrupted);
  if (res && !res.headers.has("x-tracker-asleep")) return res;
  return wantsPage(req) ? waitingPage(req.headers) : plain(503);
}

/** Beim Ausliefern lädt Cloudflare das Objekt neu, laufende Anfragen brechen dann ab. */
function interrupted(err: unknown): undefined {
  console.error("Tracker nicht erreicht:", err);
}

function tracker(env: Env) {
  const space = env.JURISDICTION ? env.TRACKER.jurisdiction(env.JURISDICTION as DurableObjectJurisdiction) : env.TRACKER;
  return space.getByName("tracker");
}

function plain(status: number): Response {
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}
