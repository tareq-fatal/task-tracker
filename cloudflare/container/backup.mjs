// Sicherung der Datenbank: ganz, gepackt, verschlüsselt.
//
//   node backup.mjs save <Name>       sichern und in die Ablage legen
//   node backup.mjs restore <Name>    aus der Ablage holen, prüfen, einspielen
//   node backup.mjs decrypt <Datei>   nur entschlüsseln, SQL auf die Ausgabe
//
// save und restore laufen im Container (start.sh, src/tracker.ts) und finden die
// Datenbank über die PG…-Variablen, die Ablage über STORAGE_URL. decrypt braucht nur Node und BACKUP_KEY und läuft
// auf jedem Rechner. BACKUP_KEY ist das Startpasswort (ADMIN_PASSWORD bei GitHub).
//
// Aufbau einer Datei: "TTB1", 16 Byte Salz, 12 Byte Zähler, Inhalt (AES-256-GCM über
// gzip), 16 Byte Prüfsumme. Stimmt die Prüfsumme nicht, wird nichts eingespielt.

import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip, createGzip } from "node:zlib";

const MAGIC = Buffer.from("TTB1");
const HEAD = MAGIC.length + 16 + 12;
const TAG = 16;

function keyFor(salt) {
  const secret = process.env.BACKUP_KEY;
  if (!secret) throw new Error("BACKUP_KEY fehlt");
  return scryptSync(secret, salt, 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
}

/** SQL-Strom → verschlüsselte Datei. */
export async function encrypt(source, target) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(salt), iv);
  const out = createWriteStream(target, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(source, createGzip(), cipher, out, { end: false });
  out.end(cipher.getAuthTag());
  await once(out, "finish");
}

/** Verschlüsselte Datei → SQL. Wirft, wenn Schlüssel oder Inhalt nicht stimmen. */
export async function decrypt(file, target) {
  const { size } = await stat(file);
  const handle = await open(file);
  const head = Buffer.alloc(HEAD);
  const tag = Buffer.alloc(TAG);
  try {
    if (size <= HEAD + TAG) throw new Error("Datei ist keine Sicherung");
    await handle.read(head, 0, HEAD, 0);
    await handle.read(tag, 0, TAG, size - TAG);
  } finally {
    await handle.close();
  }
  if (!head.subarray(0, 4).equals(MAGIC)) throw new Error("Datei ist keine Sicherung");
  const decipher = createDecipheriv("aes-256-gcm", keyFor(head.subarray(4, 20)), head.subarray(20));
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(file, { start: HEAD, end: size - TAG - 1 }), decipher, createGunzip(), target);
  } catch (err) {
    throw new Error("Sicherung beschädigt oder falsches Passwort", { cause: err });
  }
}

/** Eine Anfrage an die Ablage. Mit fester Länge, sonst nimmt R2 den Strom nicht an. */
function storage(method, name, body, length = 0) {
  return new Promise((resolve, reject) => {
    const url = `${process.env.STORAGE_URL}/sicherung/${name}.ttb`;
    const req = request(url, { method, headers: { "content-length": length } }, resolve);
    req.on("error", reject);
    if (body) body.on("error", reject).pipe(req);
    else req.end();
  });
}

async function run(command, args, onStdout) {
  const child = spawn(command, args, { stdio: ["ignore", onStdout ? "pipe" : "ignore", "inherit"] });
  const done = once(child, "close");
  await Promise.all([onStdout?.(child.stdout), done]);
  const [code] = await done;
  if (code !== 0) throw new Error(`${command} endete mit ${code}`);
}

async function save(name, dir) {
  const file = path.join(dir, "neu.ttb");
  await run("pg_dump", ["--schema=public", "--no-owner", "--no-privileges"], (sql) => encrypt(sql, file));
  const { size } = await stat(file);
  const res = await storage("PUT", name, createReadStream(file), size);
  res.resume();
  // 412: Unter diesem Namen liegt schon eine, und eine Sicherung wird nie überschrieben.
  if (![204, 412].includes(res.statusCode)) throw new Error(`Ablage antwortet ${res.statusCode}`);
  // Erst was sich wieder öffnen lässt, ist eine Sicherung.
  await decrypt(await fetchBackup(name, dir), createWriteStream("/dev/null"));
  console.log(`gesichert: ${name}, ${size} Byte`);
}

async function fetchBackup(name, dir) {
  const file = path.join(dir, "geholt.ttb");
  const res = await storage("GET", name);
  if (res.statusCode !== 200) throw new Error(`Sicherung ${name} nicht gefunden (${res.statusCode})`);
  await pipeline(res, createWriteStream(file, { mode: 0o600 }));
  return file;
}

async function restore(name, dir) {
  const sql = path.join(dir, "sicherung.sql");
  await decrypt(await fetchBackup(name, dir), createWriteStream(sql, { mode: 0o600 }));
  // Erst ab hier wird die Datenbank angefasst, und alles in einem Rutsch: Geht etwas
  // schief, bleibt der alte Inhalt stehen.
  await run("psql", [
    "--no-psqlrc",
    "--quiet",
    "--single-transaction",
    "--set=ON_ERROR_STOP=1",
    "--command=DROP SCHEMA IF EXISTS public CASCADE",
    `--file=${sql}`,
  ]);
  console.log(`zurückgespielt: ${name}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [action, name = ""] = process.argv.slice(2);
  const dir = await mkdtemp(path.join(tmpdir(), "sicherung-"));
  try {
    if (action === "decrypt") await decrypt(name, process.stdout);
    else if (!/^[\w-]+$/.test(name)) throw new Error("Name der Sicherung fehlt");
    else if (action === "save") await save(name, dir);
    else if (action === "restore") await restore(name, dir);
    else throw new Error("Aufruf: backup.mjs save|restore|decrypt <Name>");
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
