import type { Tracker } from "./tracker";

/** Alles, was wrangler.jsonc und die Geheimnisse dem Worker mitgeben. */
export interface Env {
  TRACKER: DurableObjectNamespace<Tracker>;
  STORAGE: R2Bucket;
  RATE_ALL: RateLimit;
  RATE_LOGIN: RateLimit;
  RATE_TOKEN: RateLimit;
  RATE_WAKE: RateLimit;

  /** Adresse der Seite, ohne https:// */
  HOST: string;
  /** "eu": Objekt und Container bleiben in der EU. Leer beim Prüfen auf dem eigenen Rechner. */
  JURISDICTION: string;
  /** Kennung dieser Auslieferung. Ist sie neu, startet der Container neu. */
  STAND: string;
  /** Name einer Sicherung, die mit dieser Auslieferung einmal zurückgespielt wird. Sonst leer. */
  RESTORE: string;
  /** So viele Minuten nach dem letzten Klick schläft der Container ein. */
  AWAKE_MINUTES: string;

  /** Geheimnisse, von Tarek bei GitHub eingetragen. */
  DATABASE_URL: string;
  ADMIN_PASSWORD: string;
}

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "Tracker";
    }
  }
}
