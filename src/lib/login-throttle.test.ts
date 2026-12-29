import { describe, expect, it } from "vitest";
import { clientIp, createLoginThrottle } from "./login-throttle";

const MIN = 60 * 1000;

describe("login throttle", () => {
  it("bremst ein Paar aus Benutzer und Adresse nach fünf Fehlversuchen", () => {
    const t = createLoginThrottle();
    for (let i = 0; i < 4; i++) t.fail("tarek", "1.1.1.1", i);
    expect(t.blocked("tarek", "1.1.1.1", 5)).toBe(false);
    t.fail("tarek", "1.1.1.1", 5);
    expect(t.blocked("tarek", "1.1.1.1", 6)).toBe(true);
    // Dasselbe Konto von einer anderen Adresse bleibt offen: niemand sperrt andere aus.
    expect(t.blocked("tarek", "2.2.2.2", 6)).toBe(false);
  });

  it("gibt 15 Minuten nach dem letzten Fehlversuch wieder frei", () => {
    const t = createLoginThrottle();
    for (let i = 0; i < 5; i++) t.fail("tarek", "1.1.1.1", i * MIN);
    expect(t.blocked("tarek", "1.1.1.1", 4 * MIN + 15 * MIN - 1)).toBe(true);
    expect(t.blocked("tarek", "1.1.1.1", 4 * MIN + 15 * MIN)).toBe(false);
  });

  it("bremst eine Adresse, die viele Konten probiert", () => {
    const t = createLoginThrottle();
    for (let i = 0; i < 20; i++) t.fail(`name${i}`, "1.1.1.1", i);
    expect(t.blocked("nochniemand", "1.1.1.1", 21)).toBe(true);
    expect(t.blocked("nochniemand", "2.2.2.2", 21)).toBe(false);
  });

  it("bremst ein Konto, das viele Adressen probieren", () => {
    const t = createLoginThrottle();
    for (let i = 0; i < 50; i++) t.fail("tarek", `10.0.0.${i}`, i);
    expect(t.blocked("tarek", "2.2.2.2", 51)).toBe(true);
  });

  it("beginnt nach einer richtigen Anmeldung neu", () => {
    const t = createLoginThrottle();
    for (let i = 0; i < 4; i++) t.fail("tarek", "1.1.1.1", i);
    t.clear("tarek", "1.1.1.1");
    t.fail("tarek", "1.1.1.1", 5);
    expect(t.blocked("tarek", "1.1.1.1", 6)).toBe(false);
  });

  it("merkt sich nicht unbegrenzt viele Zähler", () => {
    const t = createLoginThrottle();
    for (let i = 0; i < 5; i++) t.fail("alt", "9.9.9.9", i);
    for (let i = 0; i < 10_000; i++) t.fail(`n${i}`, `ip${i}`, 10 + i);
    expect(t.blocked("alt", "9.9.9.9", 10_011)).toBe(false);
  });
});

describe("clientIp", () => {
  const h = (v: string | null) => ({ get: () => v });
  it("nimmt den letzten Eintrag: den davor kann der Besucher selbst geschrieben haben", () => {
    expect(clientIp(h("6.6.6.6, 1.2.3.4"))).toBe("1.2.3.4");
    expect(clientIp(h("1.2.3.4"))).toBe("1.2.3.4");
    expect(clientIp(h(null))).toBe("unknown");
  });
});
