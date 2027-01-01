// Die Regeln des Pförtners: was von außen erreichbar ist, welche Kopfzeilen durchgehen,
// wie die Adresse der Datenbank aussehen muss. Bewusst ohne Netz und ohne Cloudflare,
// damit jede Regel für sich prüfbar ist (test/rules.test.ts).

/** Der Sitzungs-Keks der App (SESSION_COOKIE in ../../src/lib/auth.ts). */
export const SESSION_COOKIE = "tt_session";

/**
 * Was mit einem Weg passiert:
 *   blocked  gibt es von außen nicht (404)
 *   asset    Dateien der Oberfläche: frei, wecken aber niemanden
 *   public   Anmeldung und Einladung: frei
 *   bearer   Schnittstelle, die Anfrage bringt einen eigenen Schlüssel mit (tt_mcp_…, tt_ki_…)
 *   private  alles andere: nur mit einer Anmeldung, die der Pförtner kennt
 */
export type Area = "blocked" | "asset" | "public" | "bearer" | "private";

/**
 * Innere Wege (Zeitaufgaben, Abgleich, Bot, Wandanzeige) und Unbenutztes. /_next/image
 * benutzt die App nicht, und Next.js 14 hat dort Lücken, die niemand mehr flickt.
 */
const BLOCKED = [
  "/api/cron",
  "/api/sync",
  "/api/telegram",
  "/api/wall",
  "/api/auth",
  "/api/openapi.json",
  "/api-docs",
  "/sitemap.xml",
  "/opengraph-image",
  "/_next/image",
  "/_tracker",
];

const ASSET =
  /^\/(?:_next\/static\/.+|icons\/[\w.-]+|uploads\/tenants\/[\w-]+\/logo\.\w+|logo\.svg|favicon\.ico|manifest\.webmanifest|sw\.js|(?:workbox|worker|swe-worker|fallback)-[\w-]+\.js)$/;
/** Anmeldung eines Menschen, und der Tausch der Schlüssel einer KI: Der bringt sein eigenes Geheimnis mit. */
const PUBLIC = /^\/(?:login|einladung\/[\w-]+|api\/verbinden\/(?:token|revoke))$/;
const BEARER =
  /^\/api\/(?:mcp|kontext\.md|wissen\/export|projekte\/[\w-]+\/kontext\.md|aufgaben\/[\w-]+\/kommentar)$/;
const BEARER_KEY = /^Bearer tt_mcp_[\w-]{20,}$/;
/** Claude oder ChatGPT, verbunden über /verbinden (../../docs/KI-VERBINDEN.md). */
const KI_KEY = /^Bearer tt_ki_[\w-]{43}$/;

/**
 * Der Weg, wie ihn die App am Ende versteht. null, wenn er etwas verstecken will:
 * doppelt verschlüsselte Zeichen, „..“, Rückstriche, doppelte Schrägstriche.
 */
export function cleanPath(pathname: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (/[\\\x00-\x1f\x7f]|\/\/|%[0-9a-f]{2}/i.test(path)) return null;
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return null;
  return path;
}

export function areaOf(path: string, authorization: string | null): Area {
  const lower = path.toLowerCase();
  if (BLOCKED.some((p) => lower === p || lower.startsWith(`${p}/`))) return "blocked";
  if (ASSET.test(path)) return "asset";
  if (PUBLIC.test(path)) return "public";
  if (BEARER.test(path) && BEARER_KEY.test(authorization ?? "")) return "bearer";
  if (path === "/mcp" && KI_KEY.test(authorization ?? "")) return "bearer";
  return "private";
}

/** Ruft da jemand im Browser eine Seite auf (und nicht ein Skript etwas nach)? */
export function wantsPage(req: Request): boolean {
  return req.method === "GET" && (req.headers.get("accept") ?? "").includes("text/html");
}

/**
 * Kopfzeilen, denen App oder Next.js vertrauen. Von außen kommen sie nie herein, die
 * richtigen Werte setzt der Pförtner selbst.
 */
const TRUSTED =
  /^(?:x-forwarded-.*|forwarded|x-real-ip|x-client-ip|true-client-ip|x-middleware-.*|x-invoke-.*|x-matched-path|x-now-.*|x-vercel-.*|x-sync-secret|x-wall-token|x-telegram-.*|x-tracker-.*|cf-.*|cdn-loop)$/i;
/**
 * Was der Container nicht zu wissen braucht: Komprimieren tut Cloudflare am Rand, und auf
 * „hat sich etwas geändert?“ antwortet er so, dass danach die Verbindung reißt.
 */
const NEEDLESS = /^(?:accept-encoding|if-none-match|if-modified-since)$/i;

export function innerHeaders(outer: Headers, url: URL, ip: string, area: Area): Headers {
  const headers = new Headers(outer);
  for (const name of [...headers.keys()]) if (TRUSTED.test(name) || NEEDLESS.test(name)) headers.delete(name);
  headers.set("x-forwarded-for", ip);
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
  headers.set("x-tracker-area", area);
  return headers;
}

/** Schutz-Kopfzeilen für jede Antwort. Was die App schon setzt, bleibt stehen. */
export function protect(headers: Headers, path: string): void {
  const fallback: Record<string, string> = {
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
  for (const [name, value] of Object.entries(fallback)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  if (!headers.has("content-security-policy")) {
    headers.set(
      "content-security-policy",
      path.startsWith("/uploads/")
        ? // Ein hochgeladenes Logo kann ein SVG mit Skript sein: als Bild ja, als Seite nein.
          "sandbox; default-src 'none'; style-src 'unsafe-inline'"
        : "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'"
    );
  }
}

/** Alle Werte des Sitzungs-Kekses. Mehr als einer heißt: Da hat jemand einen dazugelegt. */
export function sessionTokens(cookie: string | null): string[] {
  return cookieParts(cookie)
    .filter((part) => part.startsWith(`${SESSION_COOKIE}=`))
    .map((part) => part.slice(SESSION_COOKIE.length + 1))
    .filter(Boolean);
}

export function withoutSession(cookie: string | null): string {
  return cookieParts(cookie)
    .filter((part) => !part.startsWith(`${SESSION_COOKIE}=`))
    .join("; ");
}

function cookieParts(cookie: string | null): string[] {
  return (cookie ?? "").split(";").map((part) => part.trim());
}

/** Neue Sitzung aus einer Antwort der App. "" heißt abgemeldet, null heißt unverändert. */
export function sessionFromSetCookie(lines: string[]): string | null {
  for (const line of lines) {
    const match = /^tt_session=([^;]*)/.exec(line.trim());
    if (match) return match[1];
  }
  return null;
}

/**
 * Die Adresse der Datenbank, so wie Neon sie zum Kopieren anbietet, für beide Nutzer:
 * Prisma (Adresse) und pg_dump/psql (Umgebung, damit das Passwort in keiner Befehlszeile
 * steht). Immer die direkte Verbindung: Der Sammler („-pooler“) verträgt sich nicht mit
 * Migrationen, und ein einzelner Server mit fünf Verbindungen braucht ihn nicht. Immer
 * mit geprüftem Zertifikat.
 */
export function database(raw: string): { prisma: string; tools: Record<string, string> } {
  const found = /postgres(?:ql)?:\/\/[^\s'"]+/.exec(raw);
  // Bewusst ohne den ursprünglichen Fehler: Der trägt die ganze Adresse samt Passwort.
  if (!found || !URL.canParse(found[0])) throw new Error("DATABASE_URL ist keine Postgres-Adresse");
  const url = new URL(found[0]);
  const host = url.hostname.replace(/-pooler(?=\.)/, "");
  const name = url.pathname.slice(1);
  if (!host || !url.username || !url.password || !name) {
    throw new Error("DATABASE_URL ist unvollständig");
  }
  const port = url.port || "5432";
  const query = "sslmode=require&sslaccept=strict&connect_timeout=30&pool_timeout=30&connection_limit=5";
  return {
    prisma: `postgresql://${url.username}:${url.password}@${host}:${port}/${name}?${query}`,
    tools: {
      PGHOST: host,
      PGPORT: port,
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: decodeURIComponent(name),
      PGSSLMODE: "verify-full",
      PGSSLROOTCERT: "system",
      PGCONNECT_TIMEOUT: "30",
    },
  };
}

/** Name im Speicher zu einer Anfrage aus dem Container, null = gibt es nicht. */
export function storageKey(pathname: string): string | null {
  const path = cleanPath(pathname);
  return path && /^\/(?:anhaenge|sicherung)\/[^/].*[^/]$/.test(path) ? path.slice(1) : null;
}

export const BACKUP_PREFIX = "sicherung/";
const BACKUP_DAYS = 14;
const BACKUP_MIN = 3;

/** Welche Sicherungen weg können: älter als 14 Tage, aber nie eine der letzten drei. */
export function expiredBackups(keys: string[], today: Date): string[] {
  const oldest = new Date(today.getTime() - BACKUP_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const dated = keys.filter((key) => /^sicherung\/\d{4}-\d{2}-\d{2}/.test(key)).sort();
  return dated
    .slice(0, -BACKUP_MIN)
    .filter((key) => key.slice(BACKUP_PREFIX.length, BACKUP_PREFIX.length + 10) < oldest);
}
