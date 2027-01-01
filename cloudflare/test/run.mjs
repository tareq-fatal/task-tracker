// Der Prüf-Lauf: der ganze Aufbau auf einem Rechner, benutzt wie von einem Menschen.
//
//   docker build … -t task-tracker:basis ..     (siehe README.md)
//   npm ci && node test/run.mjs
//
// Braucht Docker, openssl und Chrome. Alles darin ist erfunden: eine Wegwerf-Datenbank
// mit eigenem Zertifikat, ein Wegwerf-Passwort, ein Speicher im Ordner .wrangler.
// Bilder und Protokoll liegen danach in $PRUEF_ORDNER.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const home = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.PRUEF_ORDNER ?? mkdtempSync(path.join(tmpdir(), "pruefung-"));
mkdirSync(out, { recursive: true });
const PORT = 8787;
const BASE = `http://localhost:${PORT}`;
const DB_HOST = "172.17.0.1"; // der Rechner selbst, aus Sicht eines Containers
const DB_PASSWORD = "p@ss/wort?1";
const PASSWORD = randomBytes(16).toString("hex");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sh = (command, ...args) => execFileSync(command, args, { cwd: home, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const sql = (text) => sh("docker", "exec", "pruef-db", "psql", "-U", "tracker", "-d", "tracker", "-XAtqc", text);

async function step(name, work) {
  const start = Date.now();
  process.stdout.write(`· ${name} … `);
  const note = await work();
  console.log(`gut (${((Date.now() - start) / 1000).toFixed(1)} s)${note ? ` ${note}` : ""}`);
}

async function until(what, check, limit = 60_000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Zeit abgelaufen: ${what}`);
}

// ── Aufbau ────────────────────────────────────────────────────────────────────

function certificates(name = "zertifikate") {
  const dir = path.join(out, name);
  mkdirSync(dir, { recursive: true });
  const at = (name) => path.join(dir, name);
  const openssl = (...args) => execFileSync("openssl", args, { stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Pruef-Lauf",
    "-addext", "basicConstraints=critical,CA:TRUE", "-keyout", at("ca.key"), "-out", at("ca.crt"));
  openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${DB_HOST}`, "-keyout", at("server.key"), "-out", at("server.csr"));
  writeFileSync(at("san"), `subjectAltName=IP:${DB_HOST}`);
  openssl("x509", "-req", "-in", at("server.csr"), "-CA", at("ca.crt"), "-CAkey", at("ca.key"), "-days", "2",
    "-extfile", at("san"), "-out", at("server.crt"));
  return dir;
}

function startDatabase(certs, name = "pruef-db", port = 5432) {
  sh("docker", "run", "-d", "--name", name, "-p", `${port}:5432`, "-v", `${certs}:/z:ro`,
    "-e", "POSTGRES_USER=tracker", "-e", `POSTGRES_PASSWORD=${DB_PASSWORD}`, "-e", "POSTGRES_DB=tracker",
    "--entrypoint", "bash", "postgres:18", "-c",
    "install -o postgres -m 600 /z/server.key /srv/server.key && install -o postgres /z/server.crt /srv/server.crt && " +
      "exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/srv/server.crt -c ssl_key_file=/srv/server.key");
}

let dev;
let log = "";
async function startWorker(vars) {
  log = "";
  const all = { HOST: `localhost:${PORT}`, JURISDICTION: "", AWAKE_MINUTES: "1", ...vars };
  const args = ["wrangler", "dev", "--port", String(PORT), "--host", `localhost:${PORT}`, "--test-scheduled"];
  for (const [key, value] of Object.entries(all)) args.push("--var", `${key}:${value}`);
  dev = spawn("npx", args, { cwd: home, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" } });
  const file = createWriteStream(path.join(out, `worker-${vars.STAND}.log`));
  for (const stream of [dev.stdout, dev.stderr]) {
    stream.on("data", (part) => {
      log += part;
      file.write(part);
    });
  }
  await until("wrangler dev antwortet", () => fetch(`${BASE}/robots.txt`).then((r) => r.ok, () => false), 300_000);
}
async function stopWorker() {
  if (!dev || dev.exitCode !== null) return;
  const gone = new Promise((done) => dev.once("exit", done));
  process.kill(-dev.pid, "SIGINT");
  await Promise.race([gone, sleep(20_000)]);
}

const isTracker = (id) => sh("docker", "inspect", "-f", "{{json .Config.Cmd}}", id).includes("/app/cloudflare/start.sh");
/** Der laufende Container des Trackers, "" wenn er schläft. */
function container() {
  for (const id of sh("docker", "ps", "-q").split("\n").filter(Boolean)) {
    if (isTracker(id)) return id;
  }
  return "";
}

/**
 * Schreibt mit, was die Container des Trackers ausgeben, denn wrangler dev zeigt das nicht.
 * Es begrenzt auch den Speicher nicht, also tun wir das: 512 MiB sind es live, davon
 * braucht dort das Betriebssystem etwas.
 */
let boxLog = "";
const followed = new Set();
const follower = setInterval(() => {
  const list = spawn("docker", ["ps", "-aq", "--no-trunc"], { stdio: ["ignore", "pipe", "ignore"] });
  let ids = "";
  list.stdout.on("data", (part) => (ids += part));
  list.on("close", () => {
    for (const id of ids.split("\n").filter((id) => id && !followed.has(id))) {
      followed.add(id);
      if (!isTracker(id)) continue;
      spawn("docker", ["update", "--memory", "400m", "--memory-swap", "400m", id], { stdio: "ignore" });
      const logs = spawn("docker", ["logs", "-f", id], { stdio: ["ignore", "pipe", "pipe"] });
      for (const stream of [logs.stdout, logs.stderr]) stream.on("data", (part) => (boxLog += `${id.slice(0, 6)} ${part}`));
    }
  });
}, 200);

const get = (address, init = {}) => fetch(BASE + address, { redirect: "manual", ...init });

// ── Der Lauf ──────────────────────────────────────────────────────────────────

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const TITLE = `Prüfung ${Date.now()}`;
const TODAY = new Date().toISOString().slice(0, 10);
let browser;
let page;
let taskUrl;

async function shot(name) {
  await page.screenshot({ path: path.join(out, `${name}.png`) });
}
async function login(password) {
  await page.locator('input[name="username"]').fill("admin");
  await page.locator('input[name="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
}
/** Was eine Authenticator-App zeigt, hier eigens noch einmal gerechnet. `later`: so viele halbe Minuten später. */
function codeOf(secret, later = 0) {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(Date.now() / 30_000) + later, 4);
  const mac = createHmac("sha1", Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}
/** Gibt die App der angemeldeten Person das kleine Bild wieder genau so heraus? */
async function imageIsThere() {
  await page.locator("img[src*='/download/attachment/']").first().waitFor();
  for (const image of await page.locator("img[src*='/download/attachment/']").all()) {
    const address = new URL(await image.getAttribute("src"), BASE).href.replace("thumb=1", "inline=1");
    const res = await page.request.get(address);
    if (res.status() === 200 && (await res.body()).equals(PNG)) return true;
  }
  return false;
}

async function run() {
  await step("Datenbank mit Zertifikat starten", async () => {
    const certs = certificates();
    // Das Abbild vertraut dieser Stelle, weil die Datei beim Bauen da liegt (Dockerfile).
    writeFileSync(path.join(home, "container/pruef-lauf.crt"), readFileSync(path.join(certs, "ca.crt")));
    startDatabase(certs);
    await until("Datenbank", () => {
      try {
        return sql("SELECT 1") === "1";
      } catch {
        return false;
      }
    });
  });

  const address = (password, port = 5432) =>
    `postgresql://tracker:${encodeURIComponent(password)}@${DB_HOST}:${port}/tracker?sslmode=require&channel_binding=require`;
  writeFileSync(path.join(home, ".dev.vars"), `DATABASE_URL="${address(DB_PASSWORD)}"\nADMIN_PASSWORD="${PASSWORD}"\n`);
  await step("Worker starten, dünnes Abbild bauen", () => startWorker({ STAND: "pruefung-1" }));

  await step("Pförtner: von außen gesperrt, ohne dass jemand aufwacht", async () => {
    for (const address of ["/api/cron/recurring", "/api/sync/planner", "/api/wall/tasks", "/api-docs", "/api/openapi.json", "/_next/image?url=%2Flogo.svg&w=64&q=75"]) {
      for (const method of ["GET", "POST"]) assert.equal((await get(address, { method })).status, 404, `${method} ${address}`);
    }
    const start = await get("/tasks/1?x=1", { headers: { accept: "text/html" } });
    assert.equal(start.status, 302);
    assert.equal(start.headers.get("location"), "/login?returnUrl=%2Ftasks%2F1%3Fx%3D1");
    assert.equal((await get("/api/mcp", { method: "POST" })).status, 401);
    assert.equal((await get("/", { headers: { cookie: "tt_session=erfunden", accept: "text/html" } })).status, 302);
    const robots = await get("/robots.txt");
    assert.match(await robots.text(), /Disallow: \//);
    assert.match(robots.headers.get("x-robots-tag"), /noindex/);
    const waiting = await get("/login", { headers: { accept: "text/html" } });
    assert.equal(waiting.status, 503);
    assert.match(waiting.headers.get("content-security-policy"), /default-src 'none'/);
    assert.equal((await get("/login")).status, 503);
    assert.equal(container(), "", "es läuft noch kein Container");
  });

  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({ locale: "de-DE", viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  const problems = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));

  await step("Erster Aufruf: Warteseite, dann die Anmeldung", async () => {
    await page.goto(BASE);
    await page.getByRole("heading", { name: "Der Tracker wacht auf" }).waitFor();
    await shot("1-warteseite");
    await page.locator('input[name="password"]').waitFor({ timeout: 300_000 });
    await shot("2-anmeldung");
    assert.equal(await page.getByText("Admin-2026!").count(), 0, "keine Beispiel-Zugangsdaten");
  });

  await step("Datenbank-Prüfung wie vor dem Ausliefern (test/database.mjs)", async () => {
    const image = sh("docker", "inspect", "-f", "{{.Image}}", container());
    const ask = (url) => {
      const res = spawnSync(process.execPath, ["test/database.mjs", image], { cwd: home, encoding: "utf8", env: { ...process.env, DATABASE_URL: url } });
      return `${res.status} ${res.stdout}${res.stderr}`;
    };
    const good = ask(address(DB_PASSWORD));
    assert.match(good, /^0 /, good);
    const wrong = ask(address("falsch"));
    assert.match(wrong, /^1 .*Passwort stimmen nicht/s);
    // Ein Zertifikat, für das niemand bürgt: So sähe jemand aus, der sich dazwischensetzt.
    startDatabase(certificates("fremd"), "pruef-db-fremd", 5433);
    await sleep(8000);
    const foreign = ask(address(DB_PASSWORD, 5433));
    sh("docker", "rm", "-f", "pruef-db-fremd");
    assert.equal(foreign.match(/Zertifikat der Datenbank ist nicht in Ordnung/g)?.length, 2, foreign);
    for (const text of [good, wrong, foreign]) assert.ok(!text.includes(DB_HOST) && !text.includes(DB_PASSWORD));
    return good.match(/Postgres [\d.]+/)?.[0];
  });

  await step("Dieselbe Prüfung wie später live (test/live.mjs)", async () => {
    const text = sh(process.execPath, "test/live.mjs", BASE, "pruefung-1");
    assert.ok(!text.includes("SCHLECHT"), text);
  });

  await step("Falsches Passwort wird abgelehnt, nach fünf Versuchen gebremst", async () => {
    await login("falsch");
    await page.getByText(/falsch|Invalid/i).waitFor();
    for (let i = 0; i < 4; i++) {
      await login(`falsch-${i}`);
      await page.locator('button[type="submit"]:not([disabled])').waitFor();
    }
    await login("falsch-6");
    await page.getByText("Zu viele Fehlversuche").waitFor();
    await shot("3-gebremst");
    // Ab dem elften Versuch in einer Minute bremst schon der Pförtner.
    for (let i = 0; i < 5; i++) {
      await login("falsch-7");
      await page.locator('button[type="submit"]:not([disabled])').waitFor();
    }
    await page.getByText("Das hat gerade nicht geklappt").waitFor();
  });

  // Die Bremse sitzt im Speicher der App, ein neuer Container kennt sie nicht mehr.
  await step("Container stirbt: Die Warteseite holt ihn zurück", async () => {
    sh("docker", "kill", container());
    await sleep(1500);
    await page.goto(BASE);
    await page.locator('input[name="password"]').waitFor({ timeout: 60_000 });
    assert.match(log, /Start \(app\)/, "nur aufwachen, nicht noch einmal vorbereiten");
  });

  await step("Mit dem Startpasswort anmelden: Ohne zweiten Faktor geht es nicht hinein", async () => {
    await sleep(61_000); // die Bremse des Pförtners zählt je Minute
    await login(PASSWORD);
    await page.waitForURL(`${BASE}/zwei-faktor`);
    const cookie = (await context.cookies()).find((c) => c.name === "tt_session");
    assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === "Lax", "sicherer Keks");
    assert.equal(sql(`SELECT count(*) FROM "Session" WHERE token = '${cookie.value}'`), "0", "nur ein Abdruck in der Datenbank");
    await page.goto(`${BASE}/settings`);
    await page.waitForURL(`${BASE}/zwei-faktor`);
  });

  await step("Zweiter Faktor: einrichten, abmelden, mit Code und Ersatz-Code anmelden", async () => {
    const read = () => page.locator("main code").innerText();
    const secret = await read();
    await page.reload();
    assert.equal(await read(), secret, "neu laden ändert den QR-Code nicht");
    await until("QR-Code ist zu sehen", () => page.locator("main img[src^='data:']").evaluate((img) => img.naturalWidth > 100));
    await shot("4-zwei-faktor");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(out, "4-zwei-faktor-handy.png"), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });

    const send = async (password, code) => {
      if (password) await page.locator('input[name="password"]').fill(password);
      await page.locator('input[name="code"]').fill(code);
      await page.locator('button[type="submit"]').first().click();
    };
    await send("falsch", codeOf(secret));
    await page.getByText("Das Passwort stimmt nicht.").waitFor();
    await send(PASSWORD, String((Number(codeOf(secret)) + 1) % 1e6).padStart(6, "0"));
    await page.getByText("Der Code stimmt nicht").waitFor();
    const used = codeOf(secret);
    await send(PASSWORD, used);
    const list = page.getByTestId("ersatz-codes").locator("li");
    await list.first().waitFor();
    const spare = await list.allInnerTexts();
    assert.equal(new Set(spare).size, 10);
    await shot("4-ersatz-codes");
    for (const clear of [secret, ...spare]) assert.equal(sql(`SELECT count(*) FROM "User" u WHERE u::text LIKE '%${clear}%'`), "0", "nichts im Klartext");
    await page.getByRole("link", { name: "Gespeichert, weiter" }).click();
    await page.waitForURL(`${BASE}/`);

    const again = async () => {
      await page.goto(`${BASE}/logout`);
      await page.locator('input[name="password"]').waitFor();
      await login(PASSWORD);
      await page.locator('input[name="code"]').waitFor();
    };
    await again();
    await shot("4-anmeldung-code");
    await send("", used);
    await page.getByText("wurde schon benutzt").waitFor();
    await send("", codeOf(secret, 1)); // der nächste, damit der Prüf-Lauf nicht warten muss
    await page.waitForURL(`${BASE}/`);
    await again();
    await send("", spare[0].toUpperCase());
    await page.waitForURL(`${BASE}/`);
    assert.equal(sql(`SELECT cardinality("ersatzCodes") FROM "User" WHERE username = 'admin'`), "9");
    await again();
    await send("", spare[0]);
    await page.getByText("wurde schon benutzt").waitFor();
    await send("", spare[1]);
    await page.waitForURL(`${BASE}/`);
    const skip = page.getByRole("button", { name: /Überspringen/ });
    await skip.waitFor();
    await shot("5-angemeldet");
    await skip.click();
    await until("Einführung gemerkt", () => sql(`SELECT count(*) FROM "User" WHERE "onboardedAt" IS NOT NULL`) === "1");
  });

  await step("Aufgabe anlegen, Bild anhängen", async () => {
    await page.goto(`${BASE}/tasks/new`);
    await page.locator('input[name="title"]').fill(TITLE);
    await page.getByRole("button", { name: /Task erstellen/ }).click();
    await page.getByRole("heading", { name: TITLE }).waitFor();
    taskUrl = page.url();
    await page.locator("input[type=file]").first().setInputFiles({ name: "bild äöü.png", mimeType: "image/png", buffer: PNG });
    await page.locator("img[src*='/download/attachment/']").first().waitFor();
    await shot("6-aufgabe");
    assert.ok(await imageIsThere());
  });

  await step("Verbindung zur Datenbank ist verschlüsselt und bleibt nach einem Abbruch heil", async () => {
    const plainText = sql("SELECT count(*) FROM pg_stat_ssl JOIN pg_stat_activity USING (pid) WHERE client_addr IS NOT NULL AND NOT ssl");
    assert.equal(plainText, "0");
    const killed = sql("SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE client_addr IS NOT NULL");
    assert.ok(Number(killed) > 0);
    await sleep(16_000); // so lange vertraut Prisma einer ruhenden Verbindung, Neon schläft erst nach Minuten ein
    await page.goto(taskUrl);
    await page.getByRole("heading", { name: TITLE }).waitFor();
    return `${killed} Verbindungen gekappt`;
  });

  await step("Schnittstelle: mit Schlüssel ja, ohne nein", async () => {
    const raw = `tt_mcp_${randomBytes(32).toString("base64url")}`;
    const sum = createHash("sha256").update(raw).digest("hex");
    sql(`INSERT INTO "ApiToken" (id, name, "tokenHash", prefix, "userId", "tenantId", scopes)
         SELECT 'pruefung', 'Prüfung', '${sum}', 'tt_mcp_x', id, "tenantId", 'read,write' FROM "User" WHERE username = 'admin'`);
    const call = (key) =>
      get("/api/mcp", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ op: "list_projects", params: {} }) });
    const good = await call(raw);
    assert.equal(good.status, 200, await good.text());
    assert.equal((await call(`tt_mcp_${"x".repeat(43)}`)).status, 401);
  });

  await step("Claude verbinden: den Weg finden, zustimmen, arbeiten, erneuern, trennen", async () => {
    const back = "https://claude.ai/api/mcp/auth_callback";
    const inside = `https://localhost:${PORT}`; // so kennt die App sich selbst; live sind beide Adressen dieselbe
    const json = async (address, init) => {
      const res = await get(address, init);
      return { status: res.status, ...(await res.json()) };
    };
    const first = await get("/mcp", { method: "POST" });
    assert.equal(first.status, 401);
    const resource = await json(new URL(/resource_metadata="([^"]+)"/.exec(first.headers.get("www-authenticate"))[1]).pathname);
    assert.equal(resource.resource, `${BASE}/mcp`);
    const server = await json("/.well-known/oauth-authorization-server");
    const post = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const client = await json(new URL(server.registration_endpoint).pathname, post({ client_name: "Claude", redirect_uris: [back] }));
    assert.equal(client.status, 201);
    assert.equal((await json("/api/verbinden/register", post({ redirect_uris: ["https://boese.example/"] }))).status, 400);

    // Ein Mensch stimmt zu. Was er danach bei Claude sähe, fängt der Prüf-Lauf ab.
    const verifier = randomBytes(48).toString("base64url");
    const ask = `${new URL(server.authorization_endpoint).pathname}?${new URLSearchParams({
      response_type: "code", client_id: client.client_id, redirect_uri: back, state: "a/b+c=", scope: "read write", resource: `${inside}/mcp`,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    })}`;
    const stranger = await get(ask, { headers: { accept: "text/html" } });
    assert.equal(stranger.headers.get("location"), `/login?returnUrl=${encodeURIComponent(ask)}`);
    await page.route("https://claude.ai/**", (route) => route.fulfill({ body: "zurück bei Claude" }));
    await page.goto(BASE + ask);
    const yes = page.getByRole("button", { name: "Verbinden" });
    await yes.waitFor();
    await shot("7-claude-verbinden");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("7-claude-verbinden-handy");
    await page.setViewportSize({ width: 1280, height: 800 });
    await yes.click();
    await page.waitForURL(/^https:\/\/claude\.ai\//);
    const answer = new URL(page.url()).searchParams;
    assert.equal(answer.get("state"), "a/b+c=");

    const token = (fields) => json("/api/verbinden/token", { method: "POST", body: new URLSearchParams({ client_id: "claude", ...fields }) });
    const keys = await token({ grant_type: "authorization_code", code: answer.get("code"), redirect_uri: back, code_verifier: verifier, resource: `${inside}/mcp` });
    assert.equal(keys.status, 200, JSON.stringify(keys));
    const mcp = (key, method, params = {}) =>
      json("/mcp", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const tool = async (key, name, args = {}) => {
      const { result } = await mcp(key, "tools/call", { name, arguments: args });
      assert.ok(result && !result.isError, JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    assert.equal((await mcp(keys.access_token, "initialize", { protocolVersion: "2025-11-25" })).result.serverInfo.name, "task-tracker");
    assert.ok((await mcp(keys.access_token, "tools/list")).result.tools.length > 10);
    assert.equal((await tool(keys.access_token, "whoami")).user.username, "admin");
    const project = await tool(keys.access_token, "create_project", { name: "Von Claude" });
    const task = await tool(keys.access_token, "create_task", { title: "Von Claude angelegt", projectId: project.id, priority: "P1", steps: ["eins", "zwei"] });
    await tool(keys.access_token, "update_task", { taskId: task.id, scrumColumn: "in-progress", descriptionAppend: "Läuft." });
    await tool(keys.access_token, "wissen_schreiben", { projectId: project.id, slug: "stand", anhang: "## Heute\nVerbunden." });
    await tool(keys.access_token, "entscheidung_hinzufuegen", { projectId: project.id, was: "Claude darf mitarbeiten", warum: "damit nichts verloren geht" });
    assert.match(JSON.stringify(await tool(keys.access_token, "projekt_kontext", { projectId: project.id })), /Verbunden.*Claude darf mitarbeiten|Claude darf mitarbeiten.*Verbunden/s);
    await page.goto(`${BASE}/tasks/${task.id}`);
    await page.getByRole("heading", { name: "Von Claude angelegt" }).waitFor();

    const renew = () => token({ grant_type: "refresh_token", refresh_token: keys.refresh_token });
    const [a, b] = await Promise.all([renew(), renew()]); // zwei zugleich bekommen dieselbe Antwort
    assert.equal(a.status, 200, JSON.stringify(a));
    assert.deepEqual([a.access_token, a.refresh_token], [b.access_token, b.refresh_token]);
    assert.deepEqual((await tool(a.access_token, "list_tasks", { query: "Von Claude" })).map((t) => t.id), [task.id]);
    for (const secret of [keys.access_token, keys.refresh_token, a.access_token, a.refresh_token]) {
      assert.equal(sql(`SELECT count(*) FROM "KiVerbindung" k WHERE k::text LIKE '%${secret}%'`), "0", "nur Abdrücke in der Datenbank");
    }

    await page.goto(`${BASE}/settings/verbindungen`);
    await page.getByTestId("ki-verbindungen").getByText("Claude").waitFor();
    await shot("8-verbindungen");
    await page.getByRole("button", { name: "Trennen" }).click();
    await page.getByText("Noch keine Verbindung").waitFor();
    assert.equal((await mcp(a.access_token, "ping")).status, 401);
    assert.equal((await token({ grant_type: "refresh_token", refresh_token: a.refresh_token })).status, 400);
    sql(`DELETE FROM "Project" WHERE name = 'Von Claude'`);
    sql(`DELETE FROM "Task" WHERE title = 'Von Claude angelegt'`);
  });

  await step("Neustart: Der Anhang ist noch da", async () => {
    sh("docker", "kill", container());
    await sleep(1500);
    await page.goto(taskUrl);
    await page.getByRole("heading", { name: TITLE }).waitFor({ timeout: 60_000 });
    assert.ok(await imageIsThere());
  });

  await step("Viele Anfragen hintereinander und zugleich", async () => {
    const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    const since = (await get("/logo.svg")).headers.get("last-modified");
    assert.ok(since);
    const retries = () => log.match(/Neuer Versuch/g)?.length ?? 0;
    const notes = [];
    const round = async (name, count, width, headersOf) => {
      const before = retries();
      const seen = {};
      for (let i = 0; i < count; i += width) {
        const batch = Array.from({ length: width }, async (_, k) => {
          const res = await get(headersOf(i + k)[0], { headers: headersOf(i + k)[1] });
          await res.arrayBuffer();
          seen[res.status] = (seen[res.status] ?? 0) + 1;
        });
        await Promise.all(batch);
      }
      await sleep(300);
      notes.push(`${name}: ${JSON.stringify(seen)}, neue Versuche ${retries() - before}`);
    };
    await round("Datei einzeln", 60, 1, () => ["/logo.svg", {}]);
    await round("Datei mit Rückfrage", 60, 1, (i) => ["/logo.svg", i % 2 ? { "if-modified-since": since } : {}]);
    await round("Seiten zugleich", 60, 10, () => ["/list", { cookie, rsc: "1" }]);
    await round("gemischt zugleich", 60, 10, (i) => (i % 2 ? ["/logo.svg", { "if-modified-since": since }] : ["/list", { cookie, rsc: "1" }]));
    return `\n    ${notes.join("\n    ")}\n   `;
  });

  await step("Großes Foto, 900 Aufgaben als Excel und PDF, mit 400 MiB Speicher", async () => {
    const id = container();
    assert.equal(sh("docker", "inspect", "-f", "{{.HostConfig.Memory}}", id), String(400 * 1024 * 1024));
    const photo = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(4000, 3000);
      const paint = canvas.getContext("2d");
      const dots = paint.createImageData(4000, 3000);
      for (let i = 0; i < dots.data.length; i++) dots.data[i] = i % 4 === 3 ? 255 : Math.random() * 90 + 80;
      paint.putImageData(dots, 0, 0);
      let blob;
      for (let quality = 0.4; !(blob?.size > 3e6) && quality < 1; quality += 0.05) {
        blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let text = "";
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return btoa(text);
    });
    const bytes = Buffer.from(photo, "base64");
    assert.ok(bytes.length > 3e6 && bytes.length < 5.9e6, `Foto hat ${bytes.length} Byte`);
    await page.locator("input[type=file]").first().setInputFiles({ name: "foto.jpg", mimeType: "image/jpeg", buffer: bytes });
    await page.getByText("foto.jpg").first().waitFor();

    sql(`INSERT INTO "Task" SELECT (json_populate_record(t, json_build_object('id', 'masse-' || n, 'title', 'Aufgabe Nummer ' || n))).*
         FROM "Task" t, generate_series(1, 900) n WHERE t.title = '${TITLE}'`);
    for (const kind of ["tasks-excel", "kanban-pdf", "activity-pdf"]) {
      const asked = await page.request.post(`${BASE}/api/export`, { data: { kind, locale: "de" } });
      assert.ok([200, 202].includes(asked.status()), `${kind}: ${asked.status()}`);
      if (asked.status() === 200) continue;
      const { statusUrl } = await asked.json();
      const job = await until(kind, async () => {
        const state = await (await page.request.get(BASE + statusUrl)).json();
        assert.notEqual(state.status, "failed", state.error);
        return state.status === "done" && state;
      });
      const file = await page.request.get(BASE + job.downloadUrl);
      assert.equal(file.status(), 200);
      assert.equal((await file.body()).length, job.sizeBytes);
    }
    sql(`DELETE FROM "Task" WHERE id LIKE 'masse-%'`);

    const read = (file) => sh("docker", "exec", id, "sh", "-c", `cat /sys/fs/cgroup/${file}`);
    assert.match(read("memory.events"), /^oom_kill 0$/m);
    const size = sh("docker", "image", "inspect", "-f", "{{.Size}}", sh("docker", "inspect", "-f", "{{.Image}}", id));
    const anon = /^anon (\d+)$/m.exec(read("memory.stat"))[1];
    return `Foto ${(bytes.length / 1e6).toFixed(1)} MB; Spitze ${Math.round(Number(read("memory.peak")) / 1048576)} MiB, danach ${Math.round(Number(anon) / 1048576)} MiB; Abbild ${Math.round(Number(size) / 1e6)} MB`;
  });

  await step("Niemand da: Er schläft von selbst ein", async () => {
    await page.goto("about:blank");
    await until("Container schläft", () => !container(), 180_000);
  });

  await step("Täglicher Lauf weckt ihn, sichert und lässt ihn wieder schlafen", async () => {
    const res = await get("/__scheduled?cron=10+4+*+*+*");
    assert.equal(res.status, 200, await res.text());
    assert.match(log, new RegExp(`gesichert: ${TODAY},`));
    await until("Container schläft wieder", () => !container(), 30_000);
  });

  await step("Aufwachen mit bekannter Anmeldung", async () => {
    const start = Date.now();
    await page.goto(taskUrl);
    await page.getByRole("heading", { name: "Der Tracker wacht auf" }).waitFor();
    await page.getByRole("heading", { name: TITLE }).waitFor({ timeout: 60_000 });
    return `nach ${((Date.now() - start) / 1000).toFixed(1)} s zu sehen; Container: ${log.match(/wach nach \d+ ms/g)?.join(", ")}`;
  });

  await step("Keine Verbindung ist gerissen, außer als wir den Container getötet haben", async () => {
    assert.equal(log.match(/closed unexpectedly/g), null);
  });

  await step("Zurück zur Sicherung von heute", async () => {
    sql(`DELETE FROM "Task"`);
    assert.equal(sql(`SELECT count(*) FROM "Task"`), "0");
    await stopWorker();
    await startWorker({ STAND: "pruefung-2", RESTORE: TODAY });
    await page.goto(taskUrl);
    await page.getByRole("heading", { name: TITLE }).waitFor({ timeout: 300_000 });
    assert.match(boxLog, new RegExp(`gesichert: ${TODAY}.*-vor-dem-ausliefern.*zurückgespielt: ${TODAY}`, "s"));
    assert.ok(await imageIsThere());
    await shot("9-zurueckgespielt");
  });

  await step("Abmelden", async () => {
    await page.goto(`${BASE}/logout`);
    await page.locator('input[name="password"]').waitFor();
    await page.goto(taskUrl);
    await page.waitForURL(/\/login\?returnUrl=/);
  });

  await step("Sicherung auf dem eigenen Rechner öffnen", async () => {
    const file = path.join(out, "sicherung.ttb");
    sh("npx", "wrangler", "r2", "object", "get", `task-tracker/sicherung/${TODAY}.ttb`, "--local", "--jurisdiction", "eu", "--file", file);
    const text = execFileSync(process.execPath, ["container/backup.mjs", "decrypt", file], { cwd: home, env: { ...process.env, BACKUP_KEY: PASSWORD }, maxBuffer: 1e9 }).toString();
    assert.ok(text.includes(TITLE));
    // So zählt der Ablauf bei „nachsehen“, ob eine frische Sicherung da ist.
    const piped = execFileSync("npx", ["wrangler", "r2", "object", "get", `task-tracker/sicherung/${TODAY}.ttb`, "--local", "--jurisdiction", "eu", "--pipe"], { cwd: home, stdio: ["ignore", "pipe", "ignore"] });
    assert.equal(piped.length, readFileSync(file).length);
    return `${Math.round(text.length / 1024)} KiB SQL`;
  });

  if (problems.length) console.log(`Meldungen im Browser:\n  ${[...new Set(problems)].join("\n  ")}`);
}

let failed = false;
try {
  await run();
} catch (err) {
  failed = true;
  console.log("SCHLECHT");
  console.error(err);
  if (page) await shot("fehler").catch(() => undefined);
  console.error(`Letzte Zeilen des Workers:\n${log.split("\n").filter((line) => !line.includes("/_next/static/")).slice(-50).join("\n")}`);
  console.error(`Ausgaben der Container:\n${boxLog}`);
} finally {
  clearInterval(follower);
  writeFileSync(path.join(out, "container.log"), boxLog);
  await browser?.close();
  await stopWorker();
  sh("docker", "rm", "-f", "pruef-db");
  rmSync(path.join(home, "container/pruef-lauf.crt"), { force: true });
  rmSync(path.join(home, ".dev.vars"), { force: true });
}
process.exit(failed ? 1 : 0);
