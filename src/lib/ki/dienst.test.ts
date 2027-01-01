import { createHash } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Der Lebenslauf einer Verbindung gegen eine kleine Tabelle im Speicher. Dasselbe läuft im Prüf-Lauf (cloudflare/test/run.mjs)
// noch einmal gegen ein echtes Postgres.

type Zeile = Record<string, unknown>;
const tabelle = vi.hoisted(() => ({ zeilen: [] as Record<string, unknown>[], user: {} as Record<string, unknown>, tenant: {} as Record<string, unknown> }));

function passt(z: Zeile, wo: Zeile): boolean {
  return Object.entries(wo).every(([k, v]) => {
    if (k === "OR") return (v as Zeile[]).some((w) => passt(z, w));
    if (v instanceof Date || v === null || typeof v !== "object") return (z[k] ?? null) === v;
    const grenze = v as { gt?: Date; lt?: Date };
    const wert = z[k] as Date | undefined;
    return !!wert && (grenze.gt ? wert > grenze.gt : true) && (grenze.lt ? wert < grenze.lt : true);
  });
}
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => {
  const mit = (z?: Zeile) => (z ? { ...z, user: tabelle.user, tenant: tabelle.tenant } : null);
  const suchen = (wo: Zeile) => tabelle.zeilen.filter((z) => passt(z, wo));
  const aendern = (zeilen: Zeile[], data: Zeile) => {
    for (const z of zeilen) Object.assign(z, data);
    return { count: zeilen.length };
  };
  return {
    prisma: {
      user: { findFirst: async () => ({ ...tabelle.user, tenant: tabelle.tenant }) },
      kiVerbindung: {
        create: async ({ data }: { data: Zeile }) => tabelle.zeilen.push({ id: `v${tabelle.zeilen.length}`, ...data }),
        findUnique: async ({ where }: { where: Zeile }) => mit(suchen(where)[0]),
        findFirst: async ({ where }: { where: Zeile }) => mit(suchen(where)[0]),
        findMany: async ({ where }: { where: Zeile }) => suchen(where),
        update: async ({ where, data }: { where: Zeile; data: Zeile }) => aendern(suchen(where), data),
        updateMany: async ({ where, data }: { where: Zeile; data: Zeile }) => aendern(suchen(where), data),
        deleteMany: async ({ where }: { where: Zeile }) => {
          const weg = suchen(where);
          tabelle.zeilen = tabelle.zeilen.filter((z) => !weg.includes(z));
          return { count: weg.length };
        },
      },
    },
  };
});

const { abmelden, einloesen, erlauben, erneuern, trennen, verbindungen, werIstDas } = await import("./dienst");

const WORT = "w".repeat(64);
const ZIEL = "https://claude.ai/api/mcp/auth_callback";
const anfrage = { anbieter: "claude" as const, ziel: ZIEL, aufgabe: createHash("sha256").update(WORT).digest("base64url"), state: null };
const holen = async (mehr = {}) => einloesen({ code: (await erlauben("u1", anfrage, "read,write"))!, anbieter: "claude", ziel: ZIEL, pruefwort: WORT, ...mehr });
const zuletzt = () => tabelle.zeilen.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00Z") });
  tabelle.zeilen = [];
  tabelle.user = { id: "u1", name: "Tarek", username: "tarek", role: "Admin", locale: "de", tenantId: "t1", passwordHash: "hash-1", deactivatedAt: null };
  tabelle.tenant = { id: "t1", slug: "tarek", name: "Tarek", keineExterneKi: false };
});

describe("verbinden", () => {
  it("führt vom Ja zum Schlüssel, und der weist genau diesen Menschen aus", async () => {
    const s = (await holen())!;
    expect(s).toMatchObject({ giltSekunden: 3600, umfang: "read,write" });
    const wer = (await werIstDas(s.zugriff))!;
    expect(wer.user).toEqual({ id: "u1", name: "Tarek", username: "tarek", role: "Admin", locale: "de" });
    expect([...wer.scopes]).toEqual(["read", "write"]);
    expect(wer.tenant.id).toBe("t1");
  });

  it("speichert kein Geheimnis im Klartext", async () => {
    const code = (await erlauben("u1", anfrage, "read"))!;
    const s = (await einloesen({ code, anbieter: "claude", ziel: ZIEL, pruefwort: WORT }))!;
    const alles = JSON.stringify(tabelle.zeilen);
    for (const geheim of [code, s.zugriff, s.erneuern, "hash-1"]) expect(alles).not.toContain(geheim);
  });

  it("nimmt den Code nur mit dem richtigen Prüfwort, Anbieter und Ziel", async () => {
    for (const mehr of [{ pruefwort: "x".repeat(64) }, { pruefwort: "" }, { anbieter: "chatgpt" as const }, { ziel: "https://claude.com/api/mcp/auth_callback" }]) {
      expect(await holen(mehr), JSON.stringify(mehr)).toBeNull();
      expect(zuletzt().beendetWeil).toBe("verdacht");
    }
  });

  it("nimmt den Code nur einmal, und beim zweiten Mal endet alles", async () => {
    const code = (await erlauben("u1", anfrage, "read"))!;
    const e = { code, anbieter: "claude" as const, ziel: ZIEL, pruefwort: WORT };
    const s = (await einloesen(e))!;
    expect(await einloesen(e)).toBeNull();
    expect(await werIstDas(s.zugriff)).toBeNull();
    expect(zuletzt().beendetWeil).toBe("verdacht");
  });

  it("lässt den Code nach fünf Minuten verfallen und räumt ihn beim nächsten Mal weg", async () => {
    const code = (await erlauben("u1", anfrage, "read"))!;
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(await einloesen({ code, anbieter: "claude", ziel: ZIEL, pruefwort: WORT })).toBeNull();
    await erlauben("u1", anfrage, "read");
    expect(tabelle.zeilen).toHaveLength(1);
  });

  it("geht nicht, wenn der Mandant keine fremde KI erlaubt", async () => {
    tabelle.tenant.keineExterneKi = true;
    expect(await erlauben("u1", anfrage, "read")).toBeNull();
  });
});

describe("erneuern", () => {
  it("gibt neue Schlüssel, der alte Zugriff gilt noch kurz", async () => {
    const a = (await holen())!;
    vi.advanceTimersByTime(30 * 60_000);
    const b = (await erneuern(a.erneuern, "claude"))!;
    expect(new Set([a.zugriff, a.erneuern, b.zugriff, b.erneuern]).size).toBe(4);
    expect(await werIstDas(a.zugriff)).not.toBeNull();
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(await werIstDas(a.zugriff)).toBeNull();
    expect(await werIstDas(b.zugriff)).not.toBeNull();
  });

  it("gibt demselben Aufruf in der ersten Minute dieselbe Antwort", async () => {
    const a = (await holen())!;
    const b = (await erneuern(a.erneuern, "claude"))!;
    vi.advanceTimersByTime(59_000);
    const c = (await erneuern(a.erneuern, "claude"))!;
    expect([c.zugriff, c.erneuern]).toEqual([b.zugriff, b.erneuern]);
    expect(c.giltSekunden).toBe(3541);
  });

  it("beendet die Verbindung, wenn eine verbrauchte Erneuerung später auftaucht", async () => {
    const a = (await holen())!;
    const b = (await erneuern(a.erneuern, "claude"))!;
    vi.advanceTimersByTime(61_000);
    expect(await erneuern(a.erneuern, "claude")).toBeNull();
    expect(await werIstDas(b.zugriff)).toBeNull();
    expect(await erneuern(b.erneuern, "claude")).toBeNull();
    expect(zuletzt().beendetWeil).toBe("verdacht");
  });

  it("geht nicht für einen anderen Anbieter und nicht nach 60 Tagen", async () => {
    const a = (await holen())!;
    expect(await erneuern(a.erneuern, "chatgpt")).toBeNull();
    vi.advanceTimersByTime(60 * 24 * 3_600_000 + 1);
    expect(await erneuern(a.erneuern, "claude")).toBeNull();
    expect(zuletzt().beendetWeil).toBe("abgelaufen");
  });
});

describe("Ende", () => {
  it("kommt sofort bei neuem Passwort, Sperre, anderem Mandanten und Verbot", async () => {
    for (const [wo, feld, wert, weil] of [
      ["user", "passwordHash", "hash-2", "passwort"],
      ["user", "deactivatedAt", new Date(), "konto"],
      ["user", "tenantId", "t2", "konto"],
      ["tenant", "keineExterneKi", true, "mandant"],
    ] as const) {
      const s = (await holen())!;
      const vorher = tabelle[wo][feld];
      tabelle[wo][feld] = wert;
      expect(await werIstDas(s.zugriff), feld).toBeNull();
      tabelle[wo][feld] = vorher;
      expect(await werIstDas(s.zugriff), `${feld}: bleibt beendet`).toBeNull();
      expect(zuletzt().beendetWeil).toBe(weil);
    }
  });

  it("kommt mit „Trennen“, aber nur für die eigene Verbindung", async () => {
    const s = (await holen())!;
    const [{ id }] = await verbindungen("u1", "t1");
    expect(await trennen(id, "u2", "t1")).toBe(0);
    expect(await trennen(id, "u1", "t2")).toBe(0);
    expect(await werIstDas(s.zugriff)).not.toBeNull();
    expect(await trennen(id, "u1", "t1")).toBe(1);
    expect(await werIstDas(s.zugriff)).toBeNull();
    expect(await verbindungen("u1", "t1")).toEqual([]);
  });

  it("kommt, wenn sich die KI selbst abmeldet", async () => {
    for (const art of ["zugriff", "erneuern"] as const) {
      const s = (await holen())!;
      await abmelden(s[art]);
      expect(await werIstDas(s.zugriff)).toBeNull();
    }
  });

  it("kommt nach einer Stunde für den Zugriff", async () => {
    const s = (await holen())!;
    vi.advanceTimersByTime(3_600_001);
    expect(await werIstDas(s.zugriff)).toBeNull();
    expect(await erneuern(s.erneuern, "claude")).not.toBeNull();
  });
});
