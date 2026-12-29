// Bremse gegen das Raten von Passwörtern auf der Anmeldeseite.
//
// Gezählt werden nur FEHLVERSUCHE der letzten 15 Minuten, dreifach:
//   Benutzer + Adresse   5   der Normalfall: jemand probiert ein Konto durch
//   Adresse             20   jemand probiert viele Konten durch
//   Benutzer            50   viele Adressen probieren dasselbe Konto durch
// Ist eine Grenze erreicht, ist 15 Minuten Pause ab dem letzten Fehlversuch. Wer
// gebremst ist, wird gar nicht erst geprüft, sein Versuch zählt auch nicht mit.
//
// Im Speicher des Prozesses, wie rate-limit.ts: Die App läuft als EIN Prozess, und ein
// Angriff hält ihn wach. Die Grenze „Benutzer“ ist hoch, damit niemand einem anderen
// mit fünf falschen Versuchen das Konto zusperren kann.

const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = { pair: 5, ip: 20, user: 50 } as const;
/** So viele Zähler merken wir uns höchstens, danach fliegen die ältesten raus. */
const MAX_KEYS = 10_000;

type Counter = { count: number; last: number };

export type LoginThrottle = {
  blocked(username: string, ip: string, now?: number): boolean;
  fail(username: string, ip: string, now?: number): void;
  /** Nach einer richtigen Anmeldung: Der Zähler für dieses Paar beginnt neu. */
  clear(username: string, ip: string): void;
};

export function createLoginThrottle(): LoginThrottle {
  const counters = new Map<string, Counter>();

  const keys = (username: string, ip: string): [string, number][] => [
    [`pair:${username}|${ip}`, LIMITS.pair],
    [`ip:${ip}`, LIMITS.ip],
    [`user:${username}`, LIMITS.user],
  ];

  const live = (key: string, now: number): Counter | undefined => {
    const c = counters.get(key);
    if (c && now - c.last >= WINDOW_MS) {
      counters.delete(key);
      return undefined;
    }
    return c;
  };

  return {
    blocked(username, ip, now = Date.now()) {
      return keys(username, ip).some(([key, limit]) => (live(key, now)?.count ?? 0) >= limit);
    },
    fail(username, ip, now = Date.now()) {
      for (const [key] of keys(username, ip)) {
        const count = (live(key, now)?.count ?? 0) + 1;
        // Neu einreihen, damit die Map nach letztem Fehlversuch geordnet bleibt.
        counters.delete(key);
        counters.set(key, { count, last: now });
      }
      while (counters.size > MAX_KEYS) {
        const oldest = counters.keys().next().value;
        if (oldest === undefined) break;
        counters.delete(oldest);
      }
    },
    clear(username, ip) {
      counters.delete(`pair:${username}|${ip}`);
    },
  };
}

type HeaderBag = { get(name: string): string | null };

/**
 * Adresse des Besuchers, wie der eigene Proxy sie einträgt (Caddy, cloudflare/).
 * Der LETZTE Eintrag zählt: Alles davor kann der Besucher selbst geschrieben haben.
 */
export function clientIp(headers: HeaderBag): string {
  const chain = (headers.get("x-forwarded-for") ?? "").split(",");
  return chain[chain.length - 1].trim() || "unknown";
}
