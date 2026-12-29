// Prüft die Sicherung gegen eine echte Datenbank: node --test test/backup.test.mjs
// Braucht pg_dump und psql und PGHOST/PGUSER/PGPASSWORD/PGDATABASE auf eine LEERE
// Datenbank. Ohne PGDATABASE laufen nur die Teile ohne Datenbank.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { decrypt, encrypt } from "../container/backup.mjs";

const script = fileURLToPath(new URL("../container/backup.mjs", import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "sicherung-test-"));
const at = (name) => path.join(dir, name);
process.env.BACKUP_KEY = "ein langes Startpasswort";

test("verschlüsseln und wieder entschlüsseln", async () => {
  const text = "INSERT INTO aufgabe VALUES ('Prüfung äöü مرحبا');\n".repeat(5000);
  writeFileSync(at("klar.sql"), text);
  await encrypt(createReadStream(at("klar.sql")), at("a.ttb"));
  assert.ok(!readFileSync(at("a.ttb")).includes("aufgabe"));
  await decrypt(at("a.ttb"), createWriteStream(at("zurueck.sql")));
  assert.equal(readFileSync(at("zurueck.sql"), "utf8"), text);
  // So holt man den Inhalt auf dem eigenen Rechner heraus.
  const out = execFileSync(process.execPath, [script, "decrypt", at("a.ttb")], { maxBuffer: 1e8 });
  assert.equal(out.toString(), text);
});

test("falsches Passwort oder verändertes Byte: Fehler statt Datenmüll", async () => {
  const good = readFileSync(at("a.ttb"));
  const sink = () => createWriteStream(at("egal.sql"));
  process.env.BACKUP_KEY = "falsch";
  await assert.rejects(decrypt(at("a.ttb"), sink()), /beschädigt oder falsches Passwort/);
  process.env.BACKUP_KEY = "ein langes Startpasswort";
  const bad = Buffer.from(good);
  bad[bad.length >> 1] ^= 1;
  writeFileSync(at("b.ttb"), bad);
  await assert.rejects(decrypt(at("b.ttb"), sink()), /beschädigt oder falsches Passwort/);
  writeFileSync(at("c.ttb"), "kurz");
  await assert.rejects(decrypt(at("c.ttb"), sink()), /keine Sicherung/);
});

// Eine Ablage im Kleinen, wie src/storage.ts sie dem Container anbietet.
const files = new Map();
const server = createServer((req, res) => {
  const name = req.url;
  if (req.method === "PUT") {
    const parts = [];
    req.on("data", (part) => parts.push(part));
    req.on("end", () => {
      files.set(name, Buffer.concat(parts));
      res.writeHead(204).end();
    });
    return;
  }
  const body = files.get(name);
  if (!body) return void res.writeHead(404).end();
  res.writeHead(200, { "content-length": body.length });
  res.end(req.method === "HEAD" ? undefined : body);
});
before(() => new Promise((ok) => server.listen(0, "127.0.0.1", ok)));
after(() => server.close());

test("sichern, Daten verlieren, zurückspielen", { skip: !process.env.PGDATABASE }, async () => {
  const sql = (command) =>
    execFileSync("psql", ["-XAtq", "--set=ON_ERROR_STOP=1", "-c", command]).toString().trim();
  const tool = async (...args) => {
    const env = { ...process.env, STORAGE_URL: `http://127.0.0.1:${server.address().port}` };
    const child = spawn(process.execPath, [script, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (part) => (text += part));
    child.stderr.on("data", (part) => (text += part));
    const code = await new Promise((ok) => child.on("close", ok));
    return { code, text };
  };
  sql(`CREATE TYPE farbe AS ENUM ('rot','blau');
       CREATE TABLE aufgabe (id serial PRIMARY KEY, titel text NOT NULL, f farbe);
       CREATE INDEX ON aufgabe (titel);
       INSERT INTO aufgabe (titel, f) VALUES ('Prüfung مرحبا','rot'), ('zweite','blau')`);
  const saved = await tool("save", "2026-12-30");
  assert.equal(saved.code, 0, saved.text);

  sql(`DELETE FROM aufgabe; CREATE TABLE spaeter_dazu (id int); INSERT INTO aufgabe (titel) VALUES ('neu')`);
  const broken = Buffer.from(files.get("/sicherung/2026-12-30.ttb"));
  broken[broken.length - 1] ^= 1;
  files.set("/sicherung/kaputt.ttb", broken);
  const refused = await tool("restore", "kaputt");
  assert.equal(refused.code, 1);
  assert.equal(sql("SELECT titel FROM aufgabe"), "neu", "eine beschädigte Sicherung ändert nichts");
  assert.equal((await tool("restore", "gibt-es-nicht")).code, 1);

  const restored = await tool("restore", "2026-12-30");
  assert.equal(restored.code, 0, restored.text);
  assert.equal(sql("SELECT titel || ':' || f FROM aufgabe ORDER BY id"), "Prüfung مرحبا:rot\nzweite:blau");
  assert.equal(sql("SELECT to_regclass('public.spaeter_dazu') IS NULL"), "t", "Späteres ist wieder weg");
  assert.equal(sql("INSERT INTO aufgabe (titel) VALUES ('danach') RETURNING id"), "3", "Zähler läuft weiter");
});

test("ohne Datenbank gibt es einen Fehler und keine halbe Sicherung", () => {
  const before = files.size;
  const env = { ...process.env, PGHOST: "127.0.0.1", PGPORT: "1", STORAGE_URL: "http://127.0.0.1:1" };
  const res = spawnSync(process.execPath, [script, "save", "2026-12-31"], { env });
  assert.equal(res.status, 1);
  assert.equal(files.size, before);
});
