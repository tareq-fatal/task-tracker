import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { VORSATZ } from "./oauth";

// Die Adresse für claude.ai: das Protokoll, die Rechte, und dass jedes Werkzeug zu seiner Operation passt.

const ctx = vi.hoisted(() => ({
  user: { id: "u1", name: "Tarek", username: "tarek", role: "Admin", locale: "de" },
  tenant: { id: "t1", slug: "tarek", name: "Tarek" },
  scopes: new Set<string>(["read", "write"]),
  tokenId: "v1",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/ki/dienst", () => ({ werIstDas: async (s: string) => (s.endsWith("A") ? ctx : null) }));

const { POST } = await import("@/app/mcp/route");
const { OPS } = await import("@/lib/mcp/ops");
const { ANLEITUNG, WERKZEUGE, werkzeugliste } = await import("./werkzeuge");

const GUT = `Bearer ${VORSATZ.zugriff}${"A".repeat(43)}`;
const senden = (koerper: unknown, kopf: Record<string, string> = {}) =>
  POST(new Request("https://tracker.example/mcp", { method: "POST", headers: { authorization: GUT, ...kopf }, body: typeof koerper === "string" ? koerper : JSON.stringify(koerper) }));
const fragen = async (method: string, params: object = {}, kopf = {}) => (await senden({ jsonrpc: "2.0", id: 7, method, params }, kopf)).json();
const rufen = async (name: string, eingabe: object = {}) => (await fragen("tools/call", { name, arguments: eingabe })).result;

describe("Protokoll", () => {
  it("begrüßt ältere Fassungen mit `initialize`", async () => {
    const { result } = await fragen("initialize", { protocolVersion: "2025-06-18" });
    expect(result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "task-tracker" }, instructions: ANLEITUNG });
    expect((await fragen("initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe("2025-11-25");
  });

  it("spricht die neue Fassung ohne Sitzung und prüft ihre Kopfzeilen", async () => {
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
    const kopf = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" };
    const { result } = await fragen("tools/list", { _meta }, kopf);
    expect(result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    expect((await senden({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta } }, { ...kopf, "mcp-method": "ping" })).status).toBe(400);
  });

  it("antwortet auf Mitteilungen nur mit 202 und auf Unsinn mit einem Fehler", async () => {
    expect((await senden({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await senden("{")).status).toBe(400);
    expect((await senden([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status).toBe(400);
    expect((await fragen("resources/list")).error.code).toBe(-32601);
  });
});

describe("Zugang", () => {
  it("ohne gültigen Schlüssel gibt es nur den Weg zur Anmeldung", async () => {
    for (const authorization of ["", `Bearer ${VORSATZ.zugriff}${"B".repeat(43)}`, `Bearer tt_mcp_${"A".repeat(64)}`]) {
      const res = await senden({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
  });

  it("keine fremde Webseite", async () => {
    expect((await senden({}, { origin: "https://boese.example" })).status).toBe(403);
  });

  it("wer nur lesen darf, sieht und kann auch nur das", async () => {
    ctx.scopes = new Set(["read"]);
    const { tools } = (await fragen("tools/list")).result;
    expect(tools.every((w: { annotations: { readOnlyHint: boolean } }) => w.annotations.readOnlyHint)).toBe(true);
    expect(await rufen("create_task", { title: "x" })).toMatchObject({ isError: true });
    ctx.scopes = new Set(["read", "write"]);
  });
});

describe("Werkzeuge", () => {
  it("führt eine Operation aus und antwortet mit ihrem Ergebnis", async () => {
    const e = await rufen("whoami");
    expect(e.isError).toBeUndefined();
    expect(JSON.parse(e.content[0].text)).toMatchObject({ user: { username: "tarek" }, canWrite: true });
  });

  it("sagt verständlich, was an der Eingabe nicht stimmt", async () => {
    const e = await rufen("create_task", { titel: "x" });
    expect(e.isError).toBe(true);
    expect(e.content[0].text).toMatch(/title: .*titel/s);
  });

  it("kennt keine Operation, die hier nicht steht", async () => {
    for (const name of ["hide_project", "log_prompt", "upload_attachment", "constructor"]) {
      expect((await fragen("tools/call", { name, arguments: {} })).error.code, name).toBe(-32602);
    }
  });

  it("passen zu lib/mcp/ops.ts: Name, Recht, Felder, Pflichtfelder", () => {
    for (const w of WERKZEUGE) {
      const op = OPS[w.name];
      expect(op, w.name).toBeDefined();
      expect(w.art === "lesen" ? "read" : "write", w.name).toBe(op.scope);
      let schema = op.schema as z.ZodTypeAny;
      while (schema instanceof z.ZodEffects) schema = schema.innerType();
      const form = (schema as z.ZodObject<z.ZodRawShape>).shape;
      for (const feld of Object.keys(w.felder)) expect(Object.keys(form), `${w.name}.${feld}`).toContain(feld);
      const pflicht = Object.entries(form).filter(([, f]) => !f.isOptional()).map(([k]) => k);
      expect([...w.pflicht].sort(), w.name).toEqual(pflicht.sort());
    }
  });

  it("nimmt jeden Wert an, den die Beschreibung nennt", () => {
    for (const w of WERKZEUGE) {
      let schema = OPS[w.name].schema as z.ZodTypeAny;
      while (schema instanceof z.ZodEffects) schema = schema.innerType();
      const form = (schema as z.ZodObject<z.ZodRawShape>).shape;
      for (const [feld, f] of Object.entries(w.felder)) {
        for (const wert of (f.enum as string[] | undefined) ?? []) expect(form[feld].safeParse(wert).success, `${w.name}.${feld}=${wert}`).toBe(true);
        for (const grenze of [f.minimum, f.maximum]) if (grenze !== undefined) expect(form[feld].safeParse(grenze).success, `${w.name}.${feld}=${grenze}`).toBe(true);
        if (f.maxLength) expect(form[feld].safeParse("a".repeat(Number(f.maxLength))).success, `${w.name}.${feld}`).toBe(true);
      }
    }
  });

  it("haben Titel in der Sprache des Menschen und verraten der KI, was etwas überschreibt", () => {
    const de = werkzeugliste(true, "de") as { name: string; title: string; annotations: Record<string, unknown> }[];
    expect(de.find((w) => w.name === "update_task")).toMatchObject({ title: "Aufgabe ändern", annotations: { destructiveHint: true } });
    expect(de.find((w) => w.name === "list_tasks")).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false } });
    expect((werkzeugliste(true, "xx") as { title: string }[])[0].title).toBe("Show the connected account");
  });
});
