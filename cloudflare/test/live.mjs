// Sieht von außen nach, ob der Tracker läuft und dicht ist, so wie ihn jeder Besucher
// erreicht. Ändert nichts und gibt nichts Geheimes aus.
//
//   node test/live.mjs https://tracker.tarekfatal.com [Kennung der Auslieferung]

const [base, stand] = process.argv.slice(2);
if (!base) throw new Error("Aufruf: node test/live.mjs <Adresse> [Kennung]");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const get = (path, init = {}) =>
  fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(30_000), ...init });
const html = { headers: { accept: "text/html" } };

function check(what, ok, detail = "") {
  console.log(`${ok ? "gut     " : "SCHLECHT"}  ${what}${ok ? "" : ` ${detail}`}`);
  if (!ok) process.exitCode = 1;
}

async function until(what, minutes, attempt) {
  const end = Date.now() + minutes * 60_000;
  let last = "";
  while (Date.now() < end) {
    try {
      const value = await attempt();
      if (value === true) return check(what, true);
      last = String(value);
    } catch (err) {
      last = err.cause?.code ?? err.message;
    }
    await sleep(3000);
  }
  check(what, false, last);
}

// Beim allerersten Mal braucht Cloudflare ein paar Minuten für Namen und Zertifikat.
await until("die Adresse antwortet", 12, async () => {
  const res = await get("/robots.txt");
  return (res.ok && (await res.text()).includes("Disallow: /")) || res.status;
});
await until(`der Tracker wacht auf${stand ? ", mit dem neuen Stand" : ""}`, 11, async () => {
  const state = await (await get("/_tracker/wake", { method: "POST" })).json();
  if (state.ready && (!stand || state.stand === stand)) return true;
  return state.reason ? `Start scheitert: ${state.reason}` : `Stand ${state.stand}`;
});

const login = await get("/login", html);
const page = await login.text();
check("die Anmeldeseite kommt", login.status === 200 && page.includes('name="password"'), login.status);
check("ohne Beispiel-Zugangsdaten", !/Admin-2026!|Demo-2026!/.test(page));
for (const [name, value] of [
  ["x-robots-tag", /noindex/],
  ["content-security-policy", /frame-ancestors 'none'/],
  ["strict-transport-security", /max-age=\d{8}/],
  ["x-frame-options", /DENY/],
  ["x-content-type-options", /nosniff/],
]) {
  check(`Kopfzeile ${name}`, value.test(login.headers.get(name) ?? ""), login.headers.get(name));
}

const start = await get("/", { headers: { ...html.headers, cookie: "tt_session=erfunden" } });
check("ohne Anmeldung nur die Anmeldeseite", start.status === 302 && start.headers.get("location") === "/login", start.status);
for (const path of ["/api/cron/recurring", "/api/sync/planner", "/api/wall/tasks", "/api-docs", "/api/openapi.json"]) {
  const res = await get(path, { method: "POST" });
  check(`${path} gibt es von außen nicht`, res.status === 404, res.status);
}
const image = await get("/_next/image?url=%2Flogo.svg&w=64&q=75");
check("die Bildverkleinerung von Next.js ist zu", image.status === 404, image.status);
const mcp = await get("/api/mcp", { method: "POST", body: "{}" });
check("die Schnittstelle verlangt einen Schlüssel", mcp.status === 401, mcp.status);
if (base.startsWith("https:")) {
  const res = await fetch(base.replace("https:", "http:"), { redirect: "manual" });
  check("http führt zu https", [301, 308].includes(res.status), res.status);
}
