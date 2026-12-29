// Antwortet die Datenbank, und zwar genau so, wie der Container sie später anspricht:
// direkt, verschlüsselt, mit geprüftem Zertifikat, einmal für Prisma und einmal für
// pg_dump/psql? Läuft vor jedem Ausliefern, damit eine falsch eingetragene Adresse
// auffällt, bevor etwas live ist. Nennt nie Adresse, Benutzer oder Passwort.
//
//   DATABASE_URL=… node test/database.mjs <Abbild>

import { spawnSync } from "node:child_process";
import { database } from "../src/rules.ts";

const image = process.argv[2] ?? "task-tracker:cloudflare";

/** Grobe Ursache statt der Meldung, denn in der steht die Adresse. */
function reason(text) {
  if (/certificate|SSL|TLS/i.test(text)) return "das Zertifikat der Datenbank ist nicht in Ordnung";
  if (/password|authentication|role .* does not exist/i.test(text)) return "Benutzer oder Passwort stimmen nicht";
  if (/database .* does not exist/i.test(text)) return "den Namen der Datenbank gibt es nicht";
  if (/version/i.test(text)) return "die Fassung der Datenbank passt nicht";
  return "sie ist nicht erreichbar";
}

function inContainer(env, command) {
  // Nur die Namen stehen in der Befehlszeile, die Werte kommen aus der Umgebung.
  const names = Object.keys(env).flatMap((name) => ["-e", name]);
  const res = spawnSync("docker", ["run", "--rm", ...names, image, ...command], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  return { ok: res.status === 0, text: `${res.stdout}\n${res.stderr}`, out: res.stdout.trim() };
}

let target;
try {
  target = database(process.env.DATABASE_URL ?? "");
} catch (err) {
  console.log(`SCHLECHT  ${err.message}`);
  process.exit(1);
}

const psql = inContainer(target.tools, ["psql", "--no-psqlrc", "-Atc", "SHOW server_version"]);
const dump = psql.ok && inContainer(target.tools, ["sh", "-c", "pg_dump --schema=public --schema-only > /dev/null"]);
const prisma = inContainer({ DATABASE_URL: target.prisma }, [
  "node",
  "-e",
  "new (require('/app/node_modules/@prisma/client').PrismaClient)().$queryRaw`SELECT 1`.then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); })",
]);

for (const [what, res] of [
  [`psql erreicht die Datenbank${psql.ok ? ` (Postgres ${psql.out.split(" ")[0]})` : ""}`, psql],
  ["pg_dump kann sie sichern", dump],
  ["Prisma erreicht sie", prisma],
]) {
  if (!res) continue;
  console.log(res.ok ? `gut       ${what}` : `SCHLECHT  ${what}: ${reason(res.text)}`);
  if (!res.ok) process.exitCode = 1;
}
if (process.env.GITHUB_ACTIONS && !/\.eu-/.test(target.tools.PGHOST) && !/^\d/.test(target.tools.PGHOST)) {
  console.log("::warning::Die Datenbank liegt offenbar nicht in der EU. Gewollt war Frankfurt (eu-central-1).");
}
