import { instanceUrl } from "@/lib/instance-url";
import { werIstDas } from "@/lib/ki/dienst";
import { alsJson, bitteAnmelden, gelesen, istObjekt, json, leer, MCP_WEG, ohneDatenbank, schluesselAus } from "@/lib/ki/oauth";
import { alsErgebnis, ausgehandelt, FASSUNGEN, lesen, type Fehler, type Kennung } from "@/lib/ki/protokoll";
import { ANLEITUNG, WERKZEUGE, werkzeugliste } from "@/lib/ki/werkzeuge";
import { requireScope, type McpContext } from "@/lib/mcp/auth";
import { McpError, OPS } from "@/lib/mcp/ops";

// Der Tracker für claude.ai und ChatGPT: das Model Context Protocol über eine Adresse (docs/KI-VERBINDEN.md). Für Claude Code
// gibt es daneben weiter mcp/task-tracker-mcp.mjs mit POST /api/mcp. Beide rufen dieselben Operationen in lib/mcp/ops.ts.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WER = { name: "task-tracker", title: "Task-Tracker", version: "1.0.0" };
/** Eine ganze Wissensseite (50.000 Zeichen) passt auch dann noch, wenn jedes Zeichen verschlüsselt ankommt. */
const HOECHSTENS = 512 * 1024;
const EINE_STUNDE_MS = 3_600_000;

/** Bremse je Verbindung, falls sich eine KI im Kreis dreht. Zum Anlegen vieler Aufgaben auf einmal reicht es gut. */
const FENSTER_MS = 5 * 60_000;
const AUFRUFE = 400;
const gezaehlt = new Map<string, { seit: number; n: number }>();
function zuViel(wer: string): boolean {
  const jetzt = Date.now();
  const z = gezaehlt.get(wer);
  if (!z || jetzt - z.seit > FENSTER_MS) {
    gezaehlt.set(wer, { seit: jetzt, n: 1 });
    return false;
  }
  return ++z.n > AUFRUFE;
}

const daneben = (id: Kennung | null, { status, ...error }: Fehler, kopf?: Record<string, string>): Response =>
  json(status, { jsonrpc: "2.0", id, error }, kopf);

/** Eine fremde Webseite im Browser hat hier nichts verloren. Die Server der Anbieter schicken keine Herkunft mit. */
const herkunftErlaubt = (herkunft: string | null): boolean =>
  herkunft === null || ["https://claude.ai", "https://claude.com", "https://chatgpt.com"].includes(herkunft);

/** Dieselbe Reihenfolge wie in /api/mcp: Werkzeug, Recht, Eingabe, erst dann die Operation. */
async function rufen(ctx: McpContext, name: string, eingabe: unknown): Promise<{ text: string; fehler?: true }> {
  const operation = OPS[name];
  if (!requireScope(ctx, operation.scope)) return { text: "This connection may only read.", fehler: true };
  const geprueft = operation.schema.safeParse(eingabe);
  if (!geprueft.success) {
    const was = geprueft.error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": ")).join("; ");
    return { text: `Invalid arguments: ${was}`, fehler: true };
  }
  try {
    return { text: JSON.stringify(await operation.run(ctx, geprueft.data as never)) };
  } catch (err) {
    if (err instanceof McpError) return { text: err.message, fehler: true };
    console.error(`[mcp] ${name} von ${ctx.user.username} missglückt:`, err);
    return { text: "Internal error. Read the task again before you repeat a change.", fehler: true };
  }
}

export async function GET(req: Request): Promise<Response> {
  return (await ohneDatenbank(req, MCP_WEG, instanceUrl())) ?? leer(405, { Allow: "POST" });
}

export async function POST(req: Request): Promise<Response> {
  if (!herkunftErlaubt(req.headers.get("origin"))) return leer(403);
  const vorab = await ohneDatenbank(req, MCP_WEG, instanceUrl());
  if (vorab) return vorab;
  const ctx = await werIstDas(schluesselAus(req) ?? "");
  if (!ctx) return bitteAnmelden(instanceUrl(), true);

  const text = await gelesen(req, HOECHSTENS);
  if (text === null) return leer(413);
  const was = lesen(req.headers, alsJson(text));
  if ("still" in was) return leer(202);
  if ("fehler" in was) return daneben(was.id, was.fehler);
  const { id, methode, angaben, neu } = was.nachricht;
  if (zuViel(ctx.tokenId)) {
    return daneben(id, { status: 429, code: -32000, message: "Too many requests. Try again in a few minutes." }, { "Retry-After": "300" });
  }
  const antwort = (inhalt: object): Response => json(200, { jsonrpc: "2.0", id, result: alsErgebnis(neu, inhalt, WER) });

  switch (methode) {
    case "server/discover":
      return antwort({ supportedVersions: FASSUNGEN, capabilities: { tools: {} }, instructions: ANLEITUNG, ttlMs: EINE_STUNDE_MS, cacheScope: "private" });
    case "initialize":
      return antwort({ protocolVersion: ausgehandelt(angaben.protocolVersion), capabilities: { tools: {} }, serverInfo: WER, instructions: ANLEITUNG });
    case "ping":
      return antwort({});
    case "tools/list":
      return antwort({ tools: werkzeugliste(ctx.scopes.has("write"), ctx.user.locale), ...(neu ? { ttlMs: EINE_STUNDE_MS, cacheScope: "private" } : {}) });
    case "tools/call": {
      const eingabe = angaben.arguments ?? {};
      if (!WERKZEUGE.some((w) => w.name === angaben.name)) return daneben(id, { status: 200, code: -32602, message: "Unknown tool" });
      if (!istObjekt(eingabe)) return daneben(id, { status: 200, code: -32602, message: "Invalid params: arguments must be an object" });
      const e = await rufen(ctx, String(angaben.name), eingabe);
      return antwort({ content: [{ type: "text", text: e.text }], ...(e.fehler ? { isError: true } : {}) });
    }
    default:
      return daneben(id, { status: neu ? 404 : 200, code: -32601, message: "Method not found" });
  }
}
