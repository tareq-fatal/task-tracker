import { beforeEach, describe, expect, it, vi } from "vitest";
import { abschnittVon, ersatzAbdruck, totp } from "./totp";

// Einrichten und Prüfen gegen ein einziges Konto im Speicher. Mit echtem Postgres läuft beides im Prüf-Lauf
// (cloudflare/test/run.mjs), dort auch das Verbrauchen der Ersatz-Codes.

type Konto = { id: string; totpGeheimnis: string | null; totpSeit: Date | null; totpZuletzt: number | null; ersatzCodes: string[] };
const da = vi.hoisted(() => ({ konto: {} as Record<string, unknown>, sitzung: "sitzung-1" }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ currentSessionId: () => da.sitzung }));
vi.mock("@/lib/prisma", () => {
  const passt = (wo: Record<string, unknown>): boolean =>
    Object.entries(wo).every(([k, v]) => {
      if (k === "OR") return (v as Record<string, unknown>[]).some(passt);
      if (v && typeof v === "object") return da.konto[k] !== null && (da.konto[k] as number) < (v as { lt: number }).lt;
      return da.konto[k] === v;
    });
  return {
    prisma: {
      user: {
        findUniqueOrThrow: async () => ({ ...da.konto }),
        update: async ({ data }: { data: object }) => Object.assign(da.konto, data),
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
          if (!passt(where)) return { count: 0 };
          Object.assign(da.konto, data);
          return { count: 1 };
        },
      },
      $executeRaw: async (_sql: TemplateStringsArray, abdruck: string) => {
        const codes = da.konto.ersatzCodes as string[];
        if (!codes.includes(abdruck)) return 0;
        da.konto.ersatzCodes = codes.filter((c) => c !== abdruck);
        return 1;
      },
    },
  };
});

const { ausschalten, codeStimmt, einrichten, einschalten, ersatzCodesFuer, mitBremse, oeffnen, verschliessen } = await import("./zwei-faktor");
const konto = () => ({ ...da.konto }) as Konto;
const jetzt = (versatz = 0) => abschnittVon(Date.now()) + versatz;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00Z") });
  process.env.SESSION_SECRET = ["nur", "zum", "pruefen"].join("-");
  da.konto = { id: "u1", totpGeheimnis: null, totpSeit: null, totpZuletzt: null, ersatzCodes: [] };
  da.sitzung = "sitzung-1";
});

describe("das Geheimnis in der Datenbank", () => {
  it("geht nur für das Konto auf, für das es verschlossen wurde", () => {
    const zu = verschliessen("GEHEIM", "u1");
    expect(zu).not.toContain("GEHEIM");
    expect(oeffnen(zu, "u1")).toBe("GEHEIM");
    expect(oeffnen(zu, "u2")).toBeNull();
    expect(oeffnen(`${zu.slice(0, -2)}AA`, "u1")).toBeNull();
    for (const kaputt of ["", "abc", "A".repeat(20)]) expect(oeffnen(kaputt, "u1")).toBeNull();
  });

  it("geht mit einem anderen SESSION_SECRET nicht auf", () => {
    const zu = verschliessen("GEHEIM", "u1");
    process.env.SESSION_SECRET = "ein-anderes";
    expect(oeffnen(zu, "u1")).toBeNull();
  });
});

describe("Einrichten", () => {
  it("bleibt beim selben Geheimnis, aber nur für dieselbe Anmeldung", async () => {
    const eins = await einrichten("u1");
    expect(await einrichten("u1")).toBe(eins);
    da.sitzung = "sitzung-2";
    const zwei = await einrichten("u1");
    expect(zwei).not.toBe(eins);
    da.sitzung = "sitzung-1";
    expect(await einschalten(konto(), totp(eins!, jetzt()))).toBe(false); // jemand anderes hat neu angefangen
  });

  it("schaltet erst mit dem richtigen Code ein und zeigt das Geheimnis danach nie wieder", async () => {
    const geheimnis = (await einrichten("u1"))!;
    expect(await einschalten(konto(), "000000")).toBe(false);
    expect(konto().totpSeit).toBeNull();
    expect(await einschalten(konto(), totp(geheimnis, jetzt()))).toBe(true);
    expect(konto().totpSeit).toEqual(new Date());
    expect(await einrichten("u1")).toBeNull();
    da.sitzung = "sitzung-2";
    expect(await codeStimmt(konto(), totp(geheimnis, jetzt()))).toBe(false); // der vom Einschalten ist verbraucht
    expect(await codeStimmt(konto(), totp(geheimnis, jetzt(1)))).toBe(true);
  });

  it("lässt sich ausschalten, danach gilt nichts mehr von vorher", async () => {
    const geheimnis = (await einrichten("u1"))!;
    await einschalten(konto(), totp(geheimnis, jetzt()));
    const [ersatz] = await ersatzCodesFuer("u1");
    await ausschalten("u1");
    expect(await codeStimmt(konto(), totp(geheimnis, jetzt(1)))).toBe(false);
    expect(await codeStimmt(konto(), ersatz)).toBe(false);
    expect(await einrichten("u1")).not.toBe(geheimnis);
  });
});

describe("Prüfen", () => {
  it("lässt von zwei Anmeldungen mit demselben Code nur eine durch", async () => {
    const geheimnis = (await einrichten("u1"))!;
    await einschalten(konto(), totp(geheimnis, jetzt(-1)));
    const beide = konto();
    const code = totp(geheimnis, jetzt());
    expect(await Promise.all([codeStimmt(beide, code), codeStimmt(beide, code)])).toEqual([true, false]);
  });

  it("nimmt jeden Ersatz-Code einmal, auch wenn sich das Geheimnis nicht mehr öffnen lässt", async () => {
    await einschalten(konto(), totp((await einrichten("u1"))!, jetzt()));
    const codes = await ersatzCodesFuer("u1");
    expect(konto().ersatzCodes).toEqual(codes.map(ersatzAbdruck));
    process.env.SESSION_SECRET = "nach-einem-umzug";
    expect(await codeStimmt(konto(), codes[3].toUpperCase())).toBe(true);
    expect(await codeStimmt(konto(), codes[3])).toBe(false);
    expect(konto().ersatzCodes).toHaveLength(9);
  });

  it("macht nach fünf Fehlversuchen eine Pause, auch wenn sie alle zugleich kommen", async () => {
    const falsch = async () => "CODE" as const;
    const viele = await Promise.all(Array.from({ length: 20 }, () => mitBremse("u9", falsch)));
    expect(viele.filter((x) => x === "CODE")).toHaveLength(5);
    expect(await mitBremse("u9", async () => null)).toBe("GEBREMST");
    expect(await mitBremse("u8", async () => null)).toBeNull(); // ein anderes Konto trifft es nicht
    vi.advanceTimersByTime(15 * 60_000);
    expect(await mitBremse("u9", async () => null)).toBeNull();
  });

  it("fängt nach einer richtigen Anmeldung wieder bei null an", async () => {
    for (let runde = 0; runde < 3; runde++) {
      for (let i = 0; i < 4; i++) expect(await mitBremse("u7", async () => "CODE" as const)).toBe("CODE");
      expect(await mitBremse("u7", async () => null)).toBeNull();
    }
  });
});
