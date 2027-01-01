import assert from "node:assert/strict";
import { test } from "node:test";
import {
  areaOf,
  cleanPath,
  database,
  expiredBackups,
  innerHeaders,
  protect,
  sessionFromSetCookie,
  sessionTokens,
  storageKey,
  withoutSession,
} from "../src/rules.ts";

const KEY = "Bearer tt_mcp_0123456789abcdefghijABCDEF";
/** Weg einer Adresse, so wie ihn der Browser oder ein Angreifer schickt. */
const area = (address: string, authorization: string | null = null) => {
  const path = cleanPath(new URL(`https://tracker.example${address}`).pathname);
  return path === null ? "blocked" : areaOf(path, authorization);
};

test("innere Wege gibt es von außen nicht, auch nicht verkleidet", () => {
  for (const address of [
    "/api/cron/recurring",
    "/api/cron",
    "/api/cron/",
    "/API/Cron/recurring",
    "/api/%63ron/recurring",
    "/api/%2563ron/recurring",
    "/api%2Fcron%2Frecurring",
    "/api//cron/recurring",
    "//api/cron/recurring",
    "/login/..%2fapi/cron/recurring",
    "/api\\cron\\recurring",
    "/api/sync/planner",
    "/api/telegram/webhook",
    "/api/wall/tasks",
    "/api/auth/google/start",
    "/api/openapi.json",
    "/api-docs",
    "/_next/image?url=%2Fapi%2Fcron%2Frecurring&w=64&q=75",
    "/_tracker/anderes",
    "/tasks/%00",
    "/tasks/%zz",
  ]) {
    assert.equal(area(address), "blocked", address);
  }
});

test("ohne Anmeldung sind nur Anmeldeseite, Einladung und Oberfläche frei", () => {
  for (const address of ["/login", "/login?returnUrl=%2Ftasks%2F1", "/einladung/Ab-_9", "/api/verbinden/token", "/api/verbinden/revoke"]) {
    assert.equal(area(address), "public", address);
  }
  for (const address of [
    "/_next/static/chunks/main-abc.js",
    "/_next/static/media/schrift.woff2",
    "/icons/icon-192.png",
    "/logo.svg",
    "/manifest.webmanifest",
    "/sw.js",
    "/workbox-1a2b3c.js",
    "/swe-worker-5c72df51bb1f6ee0.js",
    "/uploads/tenants/main/logo.png",
  ]) {
    assert.equal(area(address), "asset", address);
  }
  for (const address of [
    "/",
    "/tasks/abc",
    "/admin/users",
    "/login/x",
    "/logout",
    "/t/main",
    "/download/attachment/abc",
    "/download/export/abc?token=geheim",
    "/uploads/0123.png",
    "/api/mcp",
    "/mcp",
    "/verbinden?client_id=claude",
    "/api/verbinden/anderes",
    "/settings/verbindungen",
    "/api/kontext.md",
    "/api/push",
    "/robots.txt",
  ]) {
    assert.equal(area(address), "private", address);
  }
});

test("die Schnittstelle geht nur mit einem Schlüssel des Trackers auf", () => {
  for (const address of [
    "/api/mcp",
    "/api/kontext.md",
    "/api/wissen/export",
    "/api/projekte/p1/kontext.md",
    "/api/aufgaben/a1/kommentar",
  ]) {
    assert.equal(area(address, KEY), "bearer", address);
    assert.equal(area(address, "Bearer etwas-anderes"), "private", address);
  }
  assert.equal(area("/api/admin/mandanten", KEY), "private");
  assert.equal(area("/api/cron/recurring", KEY), "blocked");
});

test("Kopfzeilen, denen die App vertraut, kommen nur vom Pförtner", () => {
  const outer = new Headers({
    "x-forwarded-for": "6.6.6.6",
    "x-forwarded-host": "boese.example",
    "x-sync-secret": "geraten",
    "x-middleware-subrequest": "middleware:middleware",
    "x-tracker-area": "asset",
    "cf-connecting-ip": "6.6.6.6",
    "accept-encoding": "gzip",
    "if-none-match": "abc",
    cookie: "tt_locale=de",
    "next-action": "abc",
  });
  const inner = innerHeaders(outer, new URL("https://tracker.example/login"), "1.2.3.4", "public");
  assert.deepEqual(Object.fromEntries(inner), {
    cookie: "tt_locale=de",
    "next-action": "abc",
    "x-forwarded-for": "1.2.3.4",
    "x-forwarded-host": "tracker.example",
    "x-forwarded-proto": "https",
    "x-tracker-area": "public",
  });
});

test("jede Antwort trägt die Schutz-Kopfzeilen, eigene der App bleiben", () => {
  const page = new Headers({ "referrer-policy": "no-referrer" });
  protect(page, "/tasks/1");
  assert.equal(page.get("x-robots-tag"), "noindex, nofollow, noarchive");
  assert.equal(page.get("x-frame-options"), "DENY");
  assert.equal(page.get("referrer-policy"), "no-referrer");
  assert.match(page.get("content-security-policy")!, /frame-ancestors 'none'/);
  const logo = new Headers();
  protect(logo, "/uploads/tenants/main/logo.svg");
  assert.match(logo.get("content-security-policy")!, /^sandbox/);
});

test("Sitzungs-Keks finden, entfernen und aus der Antwort lesen", () => {
  assert.deepEqual(sessionTokens("a=1; tt_session=abc; b=2"), ["abc"]);
  assert.deepEqual(sessionTokens("tt_session=abc;tt_session=def"), ["abc", "def"]);
  assert.deepEqual(sessionTokens("xtt_session=abc; tt_session="), []);
  assert.deepEqual(sessionTokens(null), []);
  assert.equal(withoutSession("a=1; tt_session=abc; b=2"), "a=1; b=2");
  assert.equal(withoutSession("tt_session=abc"), "");
  assert.equal(sessionFromSetCookie(["tt_locale=de; Path=/", "tt_session=neu; Path=/; HttpOnly"]), "neu");
  assert.equal(sessionFromSetCookie(["tt_session=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]), "");
  assert.equal(sessionFromSetCookie(["tt_locale=de"]), null);
});

test("die Datenbank-Adresse geht so hinein, wie Neon sie anbietet", () => {
  const neon =
    "psql 'postgresql://nutzer:p%40ss@ep-still-1-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require'";
  const { prisma, tools } = database(neon);
  assert.equal(
    prisma,
    "postgresql://nutzer:p%40ss@ep-still-1.eu-central-1.aws.neon.tech:5432/neondb" +
      "?sslmode=require&sslaccept=strict&connect_timeout=30&pool_timeout=30&connection_limit=5"
  );
  assert.equal(tools.PGHOST, "ep-still-1.eu-central-1.aws.neon.tech");
  assert.equal(tools.PGPASSWORD, "p@ss");
  assert.equal(tools.PGSSLMODE, "verify-full");
  assert.throws(() => database("https://example.com"), /keine Postgres-Adresse/);
  assert.throws(() => database("postgres://nur-host/db"), /unvollständig/);
});

test("Fehler zur Datenbank-Adresse verraten die Adresse nicht", () => {
  for (const raw of ["mysql://u:geheim@h/d", "postgres://u:geheim@h/", "postgres://u:geheim@h:999999/d"]) {
    assert.throws(
      () => database(raw),
      (err: Error) => !String(err.message).includes("geheim"),
      raw
    );
  }
});

test("aus dem Container sind nur Anhänge und Sicherungen erreichbar", () => {
  assert.equal(storageKey("/anhaenge/tenants/main/logo.png"), "anhaenge/tenants/main/logo.png");
  assert.equal(storageKey("/sicherung/2026-12-30.ttb"), "sicherung/2026-12-30.ttb");
  for (const path of ["/", "/anhaenge", "/anhaenge/", "/anderes/x", "/anhaenge/..%2Fx", "/anhaenge/a//b"]) {
    assert.equal(storageKey(path), null, path);
  }
});

test("alte Sicherungen gehen, die letzten drei bleiben immer", () => {
  const day = (n: number) => `sicherung/2026-12-${String(n).padStart(2, "0")}.ttb`;
  const month = Array.from({ length: 30 }, (_, i) => day(i + 1));
  const gone = expiredBackups([...month, "sicherung/von-hand.ttb"], new Date("2026-12-30T04:10:00Z"));
  assert.deepEqual(gone, month.slice(0, 15));
  assert.deepEqual(expiredBackups([day(1), day(2), day(3)], new Date("2027-06-01T00:00:00Z")), []);
  assert.deepEqual(expiredBackups([], new Date()), []);
});

test("eine verbundene KI kommt nur an ihre eine Adresse", () => {
  const ki = `Bearer tt_ki_${"Ab-_".repeat(10)}xyz`;
  assert.equal(area("/mcp", ki), "bearer");
  assert.equal(area("/mcp", KEY), "private");
  for (const address of ["/api/mcp", "/api/kontext.md", "/mcp/x", "/tasks/abc"]) assert.equal(area(address, ki), "private", address);
  for (const key of [`${ki}x`, ki.slice(0, -1), `Bearer tt_kie_${"a".repeat(43)}`]) assert.equal(area("/mcp", key), "private", key);
});
