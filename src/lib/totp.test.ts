import { describe, expect, it } from "vitest";
import { abschnittVon, ersatzAbdruck, neueErsatzCodes, neuesGeheimnis, otpauth, pruefeTotp, totp } from "./totp";

/** „12345678901234567890“, das Geheimnis aus RFC 6238, Anhang B. */
const RFC = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("Codes aus der Authenticator-App", () => {
  it("rechnet wie RFC 6238 (dort stehen acht Ziffern, hier zählen die letzten sechs)", () => {
    for (const [sekunde, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]] as const) {
      expect(totp(RFC, abschnittVon(sekunde * 1000)), String(sekunde)).toBe(code);
    }
  });

  it("nimmt eine halbe Minute davor und danach, mehr nicht", () => {
    const jetzt = 1111111111_000;
    const hier = abschnittVon(jetzt);
    const nimmt = [-2, -1, 0, 1, 2].map((v) => pruefeTotp(RFC, totp(RFC, hier + v), null, jetzt));
    expect(nimmt).toEqual([null, hier - 1, hier, hier + 1, null]);
  });

  it("nimmt jeden Code nur einmal, auch keinen älteren", () => {
    const jetzt = 1111111111_000;
    const hier = abschnittVon(jetzt);
    expect(pruefeTotp(RFC, totp(RFC, hier), hier, jetzt)).toBeNull();
    expect(pruefeTotp(RFC, totp(RFC, hier - 1), hier, jetzt)).toBeNull();
    expect(pruefeTotp(RFC, totp(RFC, hier + 1), hier, jetzt)).toBe(hier + 1);
  });

  it("verzeiht Leerzeichen, sonst nichts", () => {
    const jetzt = 59_000;
    expect(pruefeTotp(RFC, " 287 082 ", null, jetzt)).toBe(1);
    for (const falsch of ["", "28708", "2870820", "28708a", "٢٨٧٠٨٢", "287-082"]) expect(pruefeTotp(RFC, falsch, null, jetzt), falsch).toBeNull();
  });

  it("macht Geheimnisse mit 160 Bit und einen Link, den jede App versteht", () => {
    const eins = neuesGeheimnis();
    expect(eins).toMatch(/^[A-Z2-7]{32}$/);
    expect(neuesGeheimnis()).not.toBe(eins);
    expect(otpauth(eins, "tarek", "Task Tracker")).toBe(`otpauth://totp/Task%20Tracker:tarek?secret=${eins}&issuer=Task%20Tracker`);
  });
});

describe("Ersatz-Codes", () => {
  it("sind zehn verschiedene, zu je 80 Bit", () => {
    const codes = neueErsatzCodes();
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[a-z2-7]{4}(-[a-z2-7]{4}){3}$/);
  });

  it("gelten auch groß, ohne Striche und mit Leerzeichen", () => {
    const da = ersatzAbdruck("abcd-efgh-2345-mnop");
    for (const so of ["ABCDEFGH2345MNOP", " abcd efgh 2345 mnop "]) expect(ersatzAbdruck(so)).toBe(da);
    expect(ersatzAbdruck("abcd-efgh-2345-mnoq")).not.toBe(da);
  });
});
