// Das eine Objekt, dem der eine Container gehört. Es weckt ihn, wartet, bis die App
// antwortet, reicht Anfragen durch, lässt die Zeitaufgaben laufen, sichert nachts die
// Datenbank und legt ihn wieder schlafen.
//
// Zustand im eigenen Speicher (kv), denn das Objekt kann jederzeit neu geladen werden,
// während der Container weiterläuft:
//   running       Auslieferung (STAND), mit der der laufende Container gestartet ist
//   prepared      Auslieferung, für die Datenbank und erstes Konto fertig sind
//   until         so lange bleibt der Container mindestens wach
//   failure       letzter missglückter Start, damit nicht jeder Klick neu dagegen läuft
//   secrets       zwei Geheimnisse der App, hier erzeugt, außerhalb kennt sie niemand
//   session:<…>   Prüfsummen der gültigen Anmeldungen mit Ablauf

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import {
  BACKUP_PREFIX,
  database,
  expiredBackups,
  sessionFromSetCookie,
  sessionTokens,
  wantsPage,
  withoutSession,
  type Area,
} from "./rules";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

const PORT = 3000;
/** Unter diesem Namen erreicht der Container die Ablage (storage.ts), sonst niemand. */
const STORAGE_HOST = "ablage.intern";
/**
 * Abgerechnet werden Speicher und Platte je wacher Stunde, Rechenzeit nur bei Arbeit. Der
 * Prüf-Lauf kommt mit 400 MiB aus, das Abbild braucht rund 450 MB Platte. Nähme Cloudflare
 * die eigene Größe eines Tages nicht mehr an: "basic" (1 GiB, 4 GB, doppelt so teuer).
 */
const SIZE = { vcpu: 1, memoryMib: 512, diskMb: 2000 };
/** Wer nicht angemeldet ist, hält den Container höchstens so lange wach. */
const ANONYMOUS_MINUTES = 3;
/** = SESSION_DAYS in ../../src/lib/auth.ts */
const SESSION_DAYS = 30;

/** Was start.sh im Container tut. */
type Mode = "app" | "prepare" | "restore";
/** Woran ein Start gescheitert ist (Endcodes von start.sh, sonst "failed"). */
type Reason = "migrate" | "account" | "backup" | "restore" | "failed";
const EXIT_CODES: Record<string, Reason> = { 21: "migrate", 22: "account", 23: "backup", 24: "restore" };
type Failure = { stand: string; reason: Reason; count: number; until: number };

class StartError extends Error {
  /** @param retry Es lag vielleicht nur am Rechner, den Cloudflare zugeteilt hat. */
  constructor(readonly reason: Reason, detail: string, readonly retry = false) {
    super(detail);
  }
}

export class Tracker extends DurableObject<Env> {
  private readonly box: Container;
  private readonly kv: SyncKvStorage;
  /** Die App antwortet. */
  private ready = false;
  /** Zeitaufgaben oder Sicherung laufen, jetzt nicht schlafen legen. */
  private busy = 0;
  private until: number;
  private booting?: Promise<void>;
  private stopping?: Promise<void>;
  /** Erfüllt sich, wenn der Container endet, mit dem Grund. */
  private ended: Promise<string> = Promise.resolve("");
  private lastRecurring = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (!ctx.container) throw new Error("Dieses Objekt hat keinen Container (wrangler.jsonc)");
    this.box = ctx.container;
    this.kv = ctx.storage.kv;
    this.until = this.kv.get<number>("until") ?? 0;
    void ctx.blockConcurrencyWhile(() => this.resume());
  }

  /** Das Objekt ist neu geladen. Läuft der Container noch, und mit welchem Stand? */
  private async resume(): Promise<void> {
    if (!this.box.running) return;
    try {
      if (this.kv.get("running") === this.env.STAND) {
        await this.connectStorage();
        await this.attach();
        this.ready = await this.answers();
      }
      if (!this.ready) await this.box.destroy();
    } catch (err) {
      console.error("Alten Container nicht übernommen:", err); // boot() räumt ihn weg
      this.ready = false;
    }
  }

  // ── Anfragen ────────────────────────────────────────────────────────────────

  async fetch(req: Request): Promise<Response> {
    const area = req.headers.get("x-tracker-area") as Area;
    const session = await this.sessionOf(req);
    const known = session !== null || area === "bearer";
    if (!known && area === "private") return toLogin(req);

    // Eine Seite zeigt lieber gleich, dass es dauert. Alles andere wartet, bis er wach ist,
    // aber nur für jemanden, den wir kennen, oder wenn ein Formular abgeschickt wird.
    const reading = req.method === "GET" || req.method === "HEAD";
    if (!this.ready && reading && (!known || area === "asset" || wantsPage(req))) return asleep();
    try {
      await this.wake();
    } catch {
      return new Response(null, { status: 503 });
    }
    if (area !== "asset") this.touch(known);

    const headers = new Headers(req.headers);
    headers.delete("x-tracker-area");
    if (session === null) {
      const rest = withoutSession(req.headers.get("cookie"));
      if (rest) headers.set("cookie", rest);
      else headers.delete("cookie");
    }
    const send = () => this.app(new Request(req, { headers }));
    try {
      const res = await send().catch((err) => {
        // Ist nur die Verbindung gerissen, darf Lesen noch einmal fragen. Schreiben nicht:
        // Vielleicht kam es an.
        if (!reading || !this.box.running) throw err;
        console.warn(`Neuer Versuch: ${req.method} ${new URL(req.url).pathname}: ${err}`);
        return send();
      });
      await this.learn(res, session);
      return res;
    } catch (err) {
      // Nur diese Anfrage, oder ist der Container weg, ohne dass wir es gemerkt haben?
      console.error("Anfrage an den Container missglückt:", err);
      if (await this.answers()) return new Response(null, { status: 502 });
      await this.halt();
      return asleep();
    }
  }

  private app(req: Request): Promise<Response> {
    // Die Strecke bis zum Container ist innen, er selbst spricht nur http.
    return this.box.getTcpPort(PORT).fetch(req.url.replace(/^https:/, "http:"), req);
  }

  /** Schlüssel der Anmeldung dieser Anfrage, null ohne gültige. */
  private async sessionOf(req: Request): Promise<string | null> {
    const tokens = sessionTokens(req.headers.get("cookie"));
    if (tokens.length !== 1) return null;
    const key = await sessionKey(tokens[0]);
    return (this.kv.get<number>(key) ?? 0) > Date.now() ? key : null;
  }

  /**
   * Eine Anmeldung kennt der Pförtner, weil er sie hat entstehen sehen. Ein erfundener
   * Keks kommt so nie bis zur App. Ob die Anmeldung noch gilt, prüft weiterhin die App.
   */
  private async learn(res: Response, session: string | null): Promise<void> {
    const token = sessionFromSetCookie(res.headers.getSetCookie());
    if (token === null) return;
    if (session) this.kv.delete(session);
    if (token) this.kv.put(await sessionKey(token), Date.now() + SESSION_DAYS * DAY);
  }

  /** Weckruf der Warteseite. Antwortet spätestens nach 20 Sekunden, dann fragt sie wieder. */
  async wakeUp(): Promise<{ ready: boolean; stand: string; reason?: Reason }> {
    const stand = this.env.STAND;
    try {
      const ready = await Promise.race([
        this.wake().then(() => {
          this.touch(false); // Zeit, die Seite auch zu laden
          return true;
        }),
        scheduler.wait(20 * SECOND).then(() => false),
      ]);
      return { ready, stand };
    } catch (err) {
      return { ready: false, stand, reason: err instanceof StartError ? err.reason : "failed" };
    }
  }

  /** Täglich, vom Zeitplan des Workers. Weckt den Container, falls er schläft. */
  async daily(): Promise<void> {
    this.busy++;
    try {
      await this.wake();
      for (const job of ["recurring", "notifications", "notification-retention"]) await this.job(job);
      await this.backup();
      for (const [key, end] of this.kv.list<number>({ prefix: "session:" })) {
        if (end < Date.now()) this.kv.delete(key);
      }
    } finally {
      this.busy--;
      await this.ctx.storage.setAlarm(Date.now() + SECOND);
    }
  }

  // ── Wach und schlafend ──────────────────────────────────────────────────────

  private wake(): Promise<void> {
    if (this.ready && this.box.running) return Promise.resolve();
    if (!this.booting) {
      this.booting = this.boot().finally(() => (this.booting = undefined));
      // Läuft zu Ende, auch wenn der Besucher geht. Der Fehler steht schon im Protokoll.
      this.ctx.waitUntil(this.booting.catch(() => undefined));
    }
    return this.booting;
  }

  private async boot(): Promise<void> {
    this.ready = false;
    await this.stopping;
    const { STAND, RESTORE } = this.env;
    const last = this.kv.get<Failure>("failure");
    const failed = last?.stand === STAND ? last : undefined;
    if (failed && failed.until > Date.now()) throw new StartError(failed.reason, "Pause nach missglücktem Start");
    try {
      if (this.box.running) await this.box.destroy();
      const mode = this.kv.get("prepared") === STAND ? "app" : RESTORE ? "restore" : "prepare";
      console.log(`Start (${mode})`);
      const begin = Date.now();
      for (let attempt = 1; ; attempt++) {
        try {
          await this.start(mode);
          await this.untilAnswering((mode === "app" ? 3 : 10) * MINUTE);
          break;
        } catch (err) {
          if (attempt === 3 || (err instanceof StartError && !err.retry)) throw err;
          console.warn(`Neuer Anlauf nach: ${err}`);
          if (this.box.running) await this.box.destroy();
          await scheduler.wait(attempt * 2 * SECOND);
        }
      }
      console.log(`wach nach ${Date.now() - begin} ms (${mode})`);
      this.kv.put("prepared", STAND);
      this.kv.delete("failure");
      this.ready = true;
    } catch (err) {
      const reason = err instanceof StartError ? err.reason : "failed";
      const count = (failed?.count ?? 0) + 1;
      const until = Date.now() + Math.min(count * 15 * SECOND, 5 * MINUTE);
      this.kv.put<Failure>("failure", { stand: STAND, reason, count, until });
      console.error("Start missglückt:", err);
      if (this.box.running) await this.box.destroy();
      throw new StartError(reason, "Start missglückt");
    }
  }

  private async start(mode: Mode): Promise<void> {
    await this.connectStorage();
    this.kv.put("running", this.env.STAND);
    const copy = `${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}-vor-dem-ausliefern`;
    this.box.start({
      image: this.box.images.tracker,
      instance: SIZE,
      enableInternet: true, // für die Datenbank
      env: mode === "app" ? this.appEnv : { ...this.appEnv, ...this.prepareEnv, ...this.backupEnv },
      entrypoint: ["/app/cloudflare/start.sh", mode, copy, this.env.RESTORE],
    });
    await this.attach();
    await this.ctx.storage.setAlarm(Date.now() + this.beat);
  }

  /** Gilt für den Container, der danach startet, und für einen, der schon läuft. */
  private connectStorage(): Promise<void> {
    return this.box.interceptOutboundHttp(STORAGE_HOST, this.ctx.exports.Storage({}));
  }

  /** Den laufenden Container (wieder) beobachten. */
  private async attach(): Promise<void> {
    const ended = this.box.monitor().then(
      () => "beendet",
      (err: unknown) => String(err instanceof Error ? err.message : err)
    );
    this.ended = ended;
    void ended.then(() => {
      if (this.ended === ended) this.ready = false;
    });
    // Nur ein Netz darunter: Schlafen legt ihn sonst alarm().
    await this.box.setInactivityTimeout(30 * MINUTE);
  }

  private async untilAnswering(limit: number): Promise<void> {
    const end = Date.now() + limit;
    while (Date.now() < end) {
      if (await this.answers()) return;
      if (!this.box.running) {
        const why = await this.ended;
        const reason = EXIT_CODES[/exit code: (\d+)/.exec(why)?.[1] ?? ""];
        throw new StartError(reason ?? "failed", `Container endete beim Start: ${why}`, !reason);
      }
      await scheduler.wait(250);
    }
    throw new StartError("failed", `App antwortet nach ${limit / SECOND} s nicht`);
  }

  private async answers(limit = 3 * SECOND): Promise<boolean> {
    try {
      const res = await this.box
        .getTcpPort(PORT)
        .fetch("http://tracker/robots.txt", { signal: AbortSignal.timeout(limit) });
      await res.arrayBuffer(); // ganz lesen, sonst reißt die Verbindung für die nächste Anfrage
      return res.ok;
    } catch {
      return false;
    }
  }

  private get beat(): number {
    return Math.min(MINUTE, (Number(this.env.AWAKE_MINUTES) * MINUTE) / 2);
  }

  /** Jemand benutzt den Tracker: wach bleiben. */
  private touch(known: boolean): void {
    const minutes = Number(this.env.AWAKE_MINUTES);
    const until = Date.now() + (known ? minutes : Math.min(minutes, ANONYMOUS_MINUTES)) * MINUTE;
    if (until > this.until + SECOND) {
      this.until = until;
      this.kv.put("until", until);
    }
  }

  /** Einmal je Minute, solange der Container läuft: Zeitaufgaben, sonst schlafen legen. */
  async alarm(): Promise<void> {
    if (!this.box.running) return;
    if (!this.busy && !this.booting && Date.now() >= this.until) return this.halt();
    await this.ctx.storage.setAlarm(Date.now() + this.beat);
    if (this.busy || !this.ready) return;
    if (!(await this.answers(30 * SECOND))) {
      console.error("Die App hängt, der nächste Zugriff startet sie neu.");
      return this.halt();
    }
    await this.job("exports");
    if (Date.now() - this.lastRecurring >= 5 * MINUTE) {
      this.lastRecurring = Date.now();
      await this.job("recurring");
    }
  }

  private halt(): Promise<void> {
    this.ready = false;
    this.stopping ??= (async () => {
      if (!this.box.running) return;
      this.box.signal(15);
      await Promise.race([this.ended, scheduler.wait(10 * SECOND)]);
      if (this.box.running) await this.box.destroy();
    })().finally(() => (this.stopping = undefined));
    return this.stopping;
  }

  // ── Arbeiten im Container ───────────────────────────────────────────────────

  private async job(name: string): Promise<void> {
    const res = await this.app(
      new Request(`http://tracker/api/cron/${name}`, {
        method: "POST",
        headers: { "x-sync-secret": this.secrets.cron },
        signal: AbortSignal.timeout(5 * MINUTE),
      })
    );
    await res.arrayBuffer();
    if (!res.ok) console.error(`Zeitaufgabe ${name}: ${res.status}`);
  }

  private async backup(): Promise<void> {
    const name = new Date().toISOString().slice(0, 10);
    const process = await this.box.exec(["node", "/app/cloudflare/backup.mjs", "save", name], {
      env: { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", ...this.backupEnv },
      stderr: "combined",
    });
    const { stdout, exitCode } = await process.output();
    const text = new TextDecoder().decode(stdout).trim();
    if (exitCode !== 0) throw new Error(`Sicherung ${name} missglückt: ${text}`);
    console.log(text);

    const list = await this.env.STORAGE.list({ prefix: BACKUP_PREFIX });
    const old = expiredBackups(list.objects.map((object) => object.key), new Date());
    if (old.length) await this.env.STORAGE.delete(old);
  }

  // ── Einstellungen der App ───────────────────────────────────────────────────

  private get secrets(): { session: string; cron: string } {
    let secrets = this.kv.get<{ session: string; cron: string }>("secrets");
    if (!secrets) {
      secrets = { session: randomHex(), cron: randomHex() };
      this.kv.put("secrets", secrets);
    }
    return secrets;
  }

  private get appEnv(): Record<string, string> {
    const origin = `https://${this.env.HOST}`;
    return {
      DATABASE_URL: database(this.env.DATABASE_URL).prisma,
      SESSION_SECRET: this.secrets.session,
      SYNC_SECRET: this.secrets.cron,
      APP_URL: origin,
      NEXT_PUBLIC_APP_URL: origin,
      UPLOAD_REMOTE_URL: `http://${STORAGE_HOST}/anhaenge`,
      COOKIE_SECURE: "true",
      DEFAULT_LOCALE: "de",
      TZ: "Europe/Berlin", // Uhrzeiten, die der Server schreibt
      // Node trennt ruhende Verbindungen sonst nach 5 Sekunden, genau wie die Gegenseite.
      KEEP_ALIVE_TIMEOUT: "65000",
      TT_ONPREM: "1", // kein Verweis auf die Android-App, die zu einem anderen Server gehört
      TT_ZWEI_FAKTOR: "pflicht", // jedes Konto, ../../docs/ZWEI-FAKTOR.md
    };
  }

  /** Für das erste Konto (bootstrap-admin.cjs) und die Migrationen. */
  private get prepareEnv(): Record<string, string> {
    return {
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD: this.env.ADMIN_PASSWORD,
      TT_LOCALE: "de",
      CHECKPOINT_DISABLE: "1",
    };
  }

  private get backupEnv(): Record<string, string> {
    return {
      STORAGE_URL: `http://${STORAGE_HOST}`,
      BACKUP_KEY: this.env.ADMIN_PASSWORD,
      ...database(this.env.DATABASE_URL).tools,
    };
  }
}

function toLogin(req: Request): Response {
  // Der Keks gilt nicht (mehr): weg damit, sonst schickt ihn der Browser weiter mit.
  const headers = new Headers({
    "cache-control": "no-store",
    "set-cookie": "tt_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
  });
  if (!wantsPage(req)) return new Response("Bitte anmelden.", { status: 401, headers });
  const url = new URL(req.url);
  const target = url.pathname + url.search;
  headers.set("location", target === "/" ? "/login" : `/login?returnUrl=${encodeURIComponent(target)}`);
  return new Response(null, { status: 302, headers });
}

/** Schläft. Was der Besucher stattdessen sieht, entscheidet index.ts. */
function asleep(): Response {
  return new Response(null, { status: 503, headers: { "x-tracker-asleep": "1", "cache-control": "no-store" } });
}

async function sessionKey(token: string): Promise<string> {
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return `session:${hex(new Uint8Array(sum))}`;
}

const randomHex = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
