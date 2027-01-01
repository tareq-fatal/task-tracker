// Das Model Context Protocol, so weit wir es brauchen: eine Nachricht hinein, eine Antwort heraus, keine Sitzung.
//
// Es gibt zwei Arten zu sprechen. Seit 2026-07-28 steht in jeder Anfrage selbst, welche Fassung sie meint, und die
// Kopfzeilen wiederholen Methode und Werkzeug. Davor begann alles mit `initialize`. Claude und ChatGPT benutzen beide.

import { istObjekt } from "./oauth";

const NEU = "2026-07-28";
const FRUEHER = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const FASSUNGEN = [NEU, ...FRUEHER];
/** Welche Fassung bei `initialize` gilt: die gewünschte, wenn wir sie können, sonst unsere neueste. */
export const ausgehandelt = (gewuenscht: unknown): string => FRUEHER.find((f) => f === gewuenscht) ?? FRUEHER[0];

const META = "io.modelcontextprotocol/";
export type Kennung = string | number;
export type Fehler = { status: number; code: number; message: string; data?: unknown };
export type Nachricht = { id: Kennung; methode: string; angaben: Record<string, unknown>; neu: boolean };
/** `still`: eine Mitteilung, auf die niemand eine Antwort erwartet. */
export type Gelesen = { nachricht: Nachricht } | { still: true } | { id: Kennung | null; fehler: Fehler };

/** Kopfzeilen sind ASCII, anderes steht als =?base64?…?= da. */
function entschluesselt(wert: string | null): string | null {
  const b64 = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(wert ?? "")?.[1];
  if (b64 === undefined) return wert;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

export function lesen(kopf: Headers, roh: unknown): Gelesen {
  const falsch = (id: Kennung | null, code: number, message: string, data?: unknown): Gelesen => ({
    id,
    fehler: { status: 400, code, message, ...(data ? { data } : {}) },
  });
  if (roh === undefined) return falsch(null, -32700, "Parse error");
  if (!istObjekt(roh) || roh.jsonrpc !== "2.0") return falsch(null, -32600, "Invalid Request: send one JSON-RPC 2.0 message");
  if (roh.id === undefined || roh.method === undefined) return { still: true };
  const id = typeof roh.id === "string" || typeof roh.id === "number" ? roh.id : null;
  if (id === null || typeof roh.method !== "string") return falsch(id, -32600, "Invalid Request");

  const angaben = istObjekt(roh.params) ? roh.params : {};
  const meta = istObjekt(angaben._meta) ? angaben._meta : {};
  const [oben, innen] = [kopf.get("mcp-protocol-version"), meta[`${META}protocolVersion`]];
  const gewuenscht = innen ?? oben;
  if (gewuenscht !== null && roh.method !== "initialize" && !FASSUNGEN.includes(String(gewuenscht))) {
    return falsch(id, -32022, "Unsupported protocol version", { supported: FASSUNGEN, requested: String(gewuenscht) });
  }
  const neu = gewuenscht === NEU;
  if (neu) {
    const zeile =
      oben !== innen
        ? "MCP-Protocol-Version"
        : kopf.get("mcp-method") !== roh.method
          ? "Mcp-Method"
          : roh.method === "tools/call" && entschluesselt(kopf.get("mcp-name")) !== angaben.name
            ? "Mcp-Name"
            : null;
    if (zeile) return falsch(id, -32020, `Header mismatch: ${zeile} is missing or does not match the request body`);
  }
  return { nachricht: { id, methode: roh.method, angaben, neu } };
}

/** Ab der neuen Fassung sagt jede Antwort, dass sie vollständig ist und von wem sie kommt. */
export const alsErgebnis = (neu: boolean, inhalt: object, wer: object): object =>
  neu ? { resultType: "complete", ...inhalt, _meta: { [`${META}serverInfo`]: wer } } : inhalt;
