// Die Anmeldung einer KI (OAuth 2.1 mit PKCE), so weit sie ohne Datenbank geht: Auskunft, Kennung, Prüfung der Anfrage.
// Den Rest macht dienst.ts. Der Weg steht in docs/KI-VERBINDEN.md.
//
// Ohne Node und ohne „@/“, siehe anbieter.ts: Auf Cloudflare antwortet hier schon der Pförtner, damit nicht jede Nachfrage
// den schlafenden Container weckt.

import { ALLE_ANBIETER, ANBIETER, anbieterVon, istAnbieter, zielErlaubt, type Anbieter } from "./anbieter";

/** Diese Adresse trägt man bei seiner KI ein. */
export const MCP_WEG = "/mcp";
/** Hier stimmt der Mensch zu. */
export const SEITE_WEG = "/verbinden";
export const REGISTER_WEG = "/api/verbinden/register";
const RESSOURCE_WEG = "/.well-known/oauth-protected-resource";
const SERVER_WEG = "/.well-known/oauth-authorization-server";
const UMFAENGE = ["read", "write"];

// ── Antworten ───────────────────────────────────────────────────────────────

const IMMER = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" };
const EINE_STUNDE = { "Cache-Control": "public, max-age=3600" };

export const leer = (status: number, kopf: Record<string, string> = {}): Response =>
  new Response(null, { status, headers: { ...IMMER, ...kopf } });

export const json = (status: number, inhalt: unknown, kopf: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(inhalt), { status, headers: { ...IMMER, "Content-Type": "application/json", ...kopf } });

export const fehler = (status: number, error: string, error_description: string, kopf?: Record<string, string>): Response =>
  json(status, { error, error_description }, kopf);

/** Der Text einer Anfrage, null wenn er zu groß ist. */
export async function gelesen(req: Request, hoechstens: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > hoechstens) return null;
  const text = await req.text();
  return text.length > hoechstens ? null : text;
}

export const istObjekt = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export function alsJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ── Auskunft und Kennung ────────────────────────────────────────────────────

/** Was geschützt ist und wo man sich anmeldet (RFC 9728). */
const ressource = (hier: string): Response =>
  json(200, {
    resource: hier + MCP_WEG,
    resource_name: "Task-Tracker",
    authorization_servers: [hier],
    scopes_supported: UMFAENGE,
    bearer_methods_supported: ["header"],
  }, EINE_STUNDE);

/** RFC 8414. `iss` in der Antwort schützt vor vertauschten Anbietern (RFC 9207). */
const anmeldeserver = (hier: string): Response =>
  json(200, {
    issuer: hier,
    authorization_endpoint: hier + SEITE_WEG,
    token_endpoint: `${hier}/api/verbinden/token`,
    registration_endpoint: hier + REGISTER_WEG,
    revocation_endpoint: `${hier}/api/verbinden/revoke`,
    scopes_supported: UMFAENGE,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  }, EINE_STUNDE);

/**
 * Dynamic Client Registration (RFC 7591), ohne etwas zu speichern: Die Kennung ist der Name des Anbieters, und der ergibt
 * sich aus den Adressen, an die der Code gehen soll. Wer andere nennt, bekommt keine.
 */
async function registrieren(req: Request): Promise<Response> {
  const wunsch = alsJson((await gelesen(req, 16 * 1024)) ?? "");
  const ziele = istObjekt(wunsch) && Array.isArray(wunsch.redirect_uris) ? wunsch.redirect_uris : [];
  const anbieter = anbieterVon(ziele);
  if (!anbieter) {
    const namen = ALLE_ANBIETER.map((a) => ANBIETER[a].name).join(", ");
    return fehler(400, "invalid_redirect_uri", `Only these assistants can connect: ${namen}.`);
  }
  return json(201, {
    client_id: anbieter,
    client_name: ANBIETER[anbieter].name,
    redirect_uris: ziele,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: UMFAENGE.join(" "),
  });
}

/** Der Schlüssel einer Verbindung aus der Kopfzeile, null wenn keiner dabei ist. */
export const schluesselAus = (req: Request): string | null =>
  /^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;

/** 401 mit dem Weg zur Anmeldung. Daran erkennt die KI, dass sie sich (neu) verbinden muss. */
export const bitteAnmelden = (hier: string, hatteSchluessel: boolean): Response =>
  fehler(401, hatteSchluessel ? "invalid_token" : "unauthorized", "Connect the Task-Tracker first.", {
    "WWW-Authenticate":
      `Bearer ${hatteSchluessel ? 'error="invalid_token", ' : ""}` +
      `resource_metadata="${hier}${RESSOURCE_WEG}${MCP_WEG}", scope="${UMFAENGE.join(" ")}"`,
  });

/** Alles, was sich ohne Datenbank beantworten lässt. null: Das macht die App. */
export function ohneDatenbank(req: Request, weg: string, hier: string): Response | Promise<Response> | null {
  if (weg === RESSOURCE_WEG || weg === RESSOURCE_WEG + MCP_WEG) {
    return req.method === "GET" ? ressource(hier) : leer(405, { Allow: "GET" });
  }
  if (weg === SERVER_WEG) return req.method === "GET" ? anmeldeserver(hier) : leer(405, { Allow: "GET" });
  if (weg === REGISTER_WEG) return req.method === "POST" ? registrieren(req) : leer(405, { Allow: "POST" });
  if (weg !== MCP_WEG) return null;
  // Wer die Adresse selbst im Browser öffnet, möchte wissen, was das ist.
  if (req.method === "GET" && (req.headers.get("accept") ?? "").includes("text/html")) {
    return leer(302, { Location: `${hier}/settings/verbindungen` });
  }
  if (req.method !== "POST") return leer(405, { Allow: "POST" });
  const schluessel = schluesselAus(req);
  return istSchluessel("zugriff", schluessel) ? null : bitteAnmelden(hier, schluessel !== null);
}

// ── Schlüssel ───────────────────────────────────────────────────────────────

/** Ein Vorsatz und 32 zufällige Bytes. Was anders aussieht, muss die Datenbank nicht sehen. */
export const VORSATZ = { code: "tt_kic_", zugriff: "tt_ki_", erneuern: "tt_kie_" } as const;
export const istSchluessel = (art: keyof typeof VORSATZ, x: unknown): x is string =>
  typeof x === "string" && x.startsWith(VORSATZ[art]) && /^[A-Za-z0-9_-]{43}$/.test(x.slice(VORSATZ[art].length));

// ── Die Anfrage, zu der ein Mensch Ja oder Nein sagt ────────────────────────

export type Anfrage = { anbieter: Anbieter; ziel: string; aufgabe: string; state: string | null };

/** Zurück zur KI, mit dem Einmalcode oder einem Nein. */
export function zurueckZurKi(
  { ziel, state }: Pick<Anfrage, "ziel" | "state">,
  hier: string,
  antwort: { code: string } | { error: string }
): string {
  const adresse = new URL(ziel);
  for (const [k, v] of Object.entries({ ...antwort, state, iss: hier })) if (v) adresse.searchParams.set(k, v);
  return adresse.href;
}

/**
 * "fremd": Die Adresse gehört keinem, den wir kennen. Dorthin geht auch keine Fehlermeldung (RFC 6749, 4.1.2.1).
 * { zurueck }: Es fehlt etwas, und die KI soll es erfahren.
 */
export function anfrageAus(p: URLSearchParams, hier: string): Anfrage | "fremd" | { zurueck: string } {
  const [anbieter, ziel, aufgabe] = [p.get("client_id"), p.get("redirect_uri") ?? "", p.get("code_challenge") ?? ""];
  if (!istAnbieter(anbieter) || !zielErlaubt(anbieter, ziel)) return "fremd";
  const state = p.get("state") || null;
  const nein = (error: string, wie = state) => ({ zurueck: zurueckZurKi({ ziel, state: wie }, hier, { error }) });
  // Erlaubt ist nur ASCII (RFC 6749, Anhang A.5), und 2000 Zeichen sind weit mehr, als jemand schickt.
  if (state !== null && !/^[\x20-\x7e]{1,2000}$/.test(state)) return nein("invalid_request", null);
  if (p.get("response_type") !== "code") return nein("unsupported_response_type");
  if (!/^[A-Za-z0-9_-]{43}$/.test(aufgabe) || p.get("code_challenge_method") !== "S256") return nein("invalid_request");
  if (!istHier(p.get("resource"), hier)) return nein("invalid_target");
  return { anbieter, ziel, aufgabe, state };
}

/** `resource` (RFC 8707): Unsere Schlüssel gelten nur hier. Fehlt die Angabe, ist auch nur dieser Server gemeint. */
export const istHier = (ressource: string | null, hier: string): boolean =>
  ressource === null || [hier, hier + MCP_WEG].includes(ressource.replace(/\/$/, ""));
