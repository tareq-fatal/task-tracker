import { describe, expect, it } from "vitest";
import { anfrageAus, istSchluessel, ohneDatenbank, VORSATZ, zurueckZurKi, type Anfrage } from "./oauth";

// Wer sich verbinden darf und wohin der Einmalcode geht. Hier entscheidet sich, ob sich jemand als „Claude“ ausgeben kann.

const HIER = "https://tracker.example";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const AUFGABE = "a".repeat(43);
const frage = (mehr: Record<string, string | null> = {}) => {
  const p = new URLSearchParams({
    response_type: "code",
    client_id: "claude",
    redirect_uri: CLAUDE,
    code_challenge: AUFGABE,
    code_challenge_method: "S256",
    state: "xyz/+ =",
    resource: `${HIER}/mcp`,
  });
  for (const [k, v] of Object.entries(mehr)) if (v === null) p.delete(k); else p.set(k, v);
  return p;
};
const ruf = async (weg: string, init?: RequestInit) => (await ohneDatenbank(new Request(HIER + weg, init), weg, HIER))!;
const register = (redirect_uris: unknown) =>
  ruf("/api/verbinden/register", { method: "POST", body: JSON.stringify({ client_name: "Claude", redirect_uris }) });

describe("Auskunft", () => {
  it("führt von der Adresse über den 401 bis zur Anmeldung", async () => {
    const nein = await ruf("/mcp", { method: "POST" });
    expect(nein.status).toBe(401);
    const wo = /resource_metadata="([^"]+)"/.exec(nein.headers.get("www-authenticate")!)![1];
    const ressource = await (await ruf(new URL(wo).pathname)).json();
    expect(ressource).toMatchObject({ resource: `${HIER}/mcp`, authorization_servers: [HIER] });
    const server = await (await ruf("/.well-known/oauth-authorization-server")).json();
    expect(server).toMatchObject({ issuer: HIER, authorization_endpoint: `${HIER}/verbinden`, code_challenge_methods_supported: ["S256"] });
    for (const k of ["token_endpoint", "registration_endpoint", "revocation_endpoint"]) expect(server[k]).toMatch(`${HIER}/api/verbinden/`);
  });

  it("lässt nur Schlüssel durch, die so aussehen wie unsere", async () => {
    const mit = (wert: string) => ohneDatenbank(new Request(`${HIER}/mcp`, { method: "POST", headers: { authorization: wert } }), "/mcp", HIER);
    expect(mit(`Bearer ${VORSATZ.zugriff}${"A".repeat(43)}`)).toBeNull();
    for (const wert of [`Bearer ${VORSATZ.erneuern}${"A".repeat(43)}`, `Bearer tt_mcp_${"a".repeat(64)}`, "Bearer x", "Basic abc"]) {
      expect((await mit(wert))!.status, wert).toBe(401);
    }
    expect(istSchluessel("zugriff", `${VORSATZ.code}${"A".repeat(43)}`)).toBe(false);
  });

  it("zeigt einem Menschen im Browser die Anleitung", async () => {
    const res = await ruf("/mcp", { headers: { accept: "text/html,*/*" } });
    expect([res.status, res.headers.get("location")]).toEqual([302, `${HIER}/settings/verbindungen`]);
    expect((await ruf("/mcp")).status).toBe(405);
  });

  it("überlässt alles andere der App", () => {
    for (const weg of ["/", "/verbinden", "/api/verbinden/token", "/.well-known/security.txt"]) {
      expect(ohneDatenbank(new Request(HIER + weg), weg, HIER)).toBeNull();
    }
  });
});

describe("Kennung (Dynamic Client Registration)", () => {
  it("ergibt sich aus den Adressen", async () => {
    for (const [ziele, wer] of [
      [[CLAUDE, "https://claude.com/api/mcp/auth_callback"], "claude"],
      [["http://localhost:54321/callback"], "claude-code"],
      [["https://chatgpt.com/connector/oauth/abc_DEF-1"], "chatgpt"],
    ] as const) {
      const res = await register(ziele);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ client_id: wer, redirect_uris: ziele, token_endpoint_auth_method: "none" });
    }
  });

  it("gibt es für niemand anderen, auch nicht gemischt oder fast richtig", async () => {
    for (const ziele of [
      [],
      null,
      "https://claude.ai/api/mcp/auth_callback",
      [CLAUDE, "https://boese.example/"],
      ["https://claude.ai.boese.example/api/mcp/auth_callback"],
      ["https://claude.ai/api/mcp/auth_callback?x=1"],
      ["http://claude.ai/api/mcp/auth_callback"],
      ["http://localhost:1234/callback/../x"],
      ["http://localhost.boese.example:1234/callback"],
      [CLAUDE, "http://localhost:1234/callback"],
    ]) {
      expect((await register(ziele)).status, JSON.stringify(ziele)).toBe(400);
    }
  });
});

describe("Anfrage", () => {
  it("geht durch, wenn alles stimmt, und trägt `state` unverändert zurück", () => {
    const a = anfrageAus(frage(), HIER) as Anfrage;
    expect(a).toEqual({ anbieter: "claude", ziel: CLAUDE, aufgabe: AUFGABE, state: "xyz/+ =" });
    const zurueck = new URL(zurueckZurKi(a, HIER, { code: "c" }));
    expect(zurueck.origin + zurueck.pathname).toBe(CLAUDE);
    expect(Object.fromEntries(zurueck.searchParams)).toEqual({ code: "c", state: "xyz/+ =", iss: HIER });
  });

  it("antwortet an keine fremde Adresse", () => {
    const falsch: Record<string, string | null>[] = [{ redirect_uri: "https://boese.example/" }, { redirect_uri: null }, { client_id: "boese" }, { client_id: "chatgpt" }, { client_id: null }];
    for (const mehr of falsch) {
      expect(anfrageAus(frage(mehr), HIER), JSON.stringify(mehr)).toBe("fremd");
    }
  });

  it("sagt der KI, was fehlt", () => {
    for (const [mehr, error] of [
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ code_challenge: null }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge_method: null }, "invalid_request"],
      [{ resource: "https://woanders.example/mcp" }, "invalid_target"],
      [{ state: "ä" }, "invalid_request"],
    ] as const) {
      const a = anfrageAus(frage(mehr), HIER);
      expect(typeof a === "object" && "zurueck" in a && new URL(a.zurueck).searchParams.get("error"), JSON.stringify(mehr)).toBe(error);
    }
  });
});
