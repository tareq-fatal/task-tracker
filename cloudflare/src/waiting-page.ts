// Die Seite, die man sieht, während der Tracker aufwacht. Ihr Skript weckt ihn und lädt
// die gewünschte Adresse neu, sobald er antwortet. Suchmaschinen und Abtaster führen
// kein Skript aus, sie wecken also niemanden.

const TEXT = {
  de: {
    title: "Der Tracker wacht auf",
    wait: "Einen Moment, meist dauert es unter zehn Sekunden.",
    long: "Es dauert länger als sonst. Nach einer Aktualisierung ist das normal.",
    failed: "Der Tracker startet gerade nicht. Bitte in ein paar Minuten noch einmal versuchen.",
    database: "Die Datenbank antwortet gerade nicht. Bitte in ein paar Minuten noch einmal versuchen.",
    noscript: "Bitte JavaScript einschalten.",
    again: "Noch einmal versuchen",
  },
  en: {
    title: "The tracker is waking up",
    wait: "One moment, it usually takes less than ten seconds.",
    long: "This is taking longer than usual. After an update that is normal.",
    failed: "The tracker is not starting right now. Please try again in a few minutes.",
    database: "The database is not answering right now. Please try again in a few minutes.",
    noscript: "Please enable JavaScript.",
    again: "Try again",
  },
  ar: {
    title: "التطبيق يستيقظ الآن",
    wait: "لحظة من فضلك، يستغرق ذلك عادةً أقل من عشر ثوانٍ.",
    long: "يستغرق الأمر وقتًا أطول من المعتاد. هذا طبيعي بعد التحديث.",
    failed: "التطبيق لا يعمل حاليًا. يرجى المحاولة مرة أخرى بعد بضع دقائق.",
    database: "قاعدة البيانات لا تستجيب حاليًا. يرجى المحاولة مرة أخرى بعد بضع دقائق.",
    noscript: "يرجى تفعيل JavaScript.",
    again: "المحاولة مرة أخرى",
  },
  tr: {
    title: "Uygulama uyanıyor",
    wait: "Bir dakika lütfen, genellikle on saniyeden az sürer.",
    long: "Bu sefer biraz uzun sürüyor. Güncellemeden sonra bu normaldir.",
    failed: "Uygulama şu anda başlamıyor. Lütfen birkaç dakika sonra tekrar deneyin.",
    database: "Veritabanı şu anda yanıt vermiyor. Lütfen birkaç dakika sonra tekrar deneyin.",
    noscript: "Lütfen JavaScript'i etkinleştirin.",
    again: "Tekrar dene",
  },
} as const;

type Language = keyof typeof TEXT;

/** Erst die in der App gewählte Sprache, dann die des Browsers, sonst Deutsch. */
export function languageOf(headers: Headers): Language {
  const chosen = /(?:^|;\s*)tt_locale=(\w+)/.exec(headers.get("cookie") ?? "")?.[1];
  const browser = (headers.get("accept-language") ?? "").split(",").map((part) => part.trim().slice(0, 2));
  return [chosen, ...browser].find((code): code is Language => !!code && code in TEXT) ?? "de";
}

export function waitingPage(headers: Headers): Response {
  const language = languageOf(headers);
  const t = TEXT[language];
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="${language}" dir="${language === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title}</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; --bg: #f6f7fb; --fg: #1e293b; --muted: #64748b; --accent: #4f46e5; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0f172a; --fg: #e2e8f0; --muted: #94a3b8; --accent: #818cf8; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg);
         font: 16px/1.5 system-ui, sans-serif; }
  main { max-width: 22rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.25rem; margin: 1.5rem 0 .25rem; }
  p { margin: 0; color: var(--muted); }
  a { display: inline-block; margin-top: 1.25rem; padding: .75rem 1.25rem; border-radius: .5rem; background: var(--accent);
      color: var(--bg); text-decoration: none; }
  [hidden] { display: none; }
  .ring { width: 2.5rem; height: 2.5rem; margin: auto; border-radius: 50%; border: 3px solid var(--muted);
          border-top-color: var(--accent); animation: turn 1s linear infinite; }
  @keyframes turn { to { transform: rotate(1turn); } }
  @media (prefers-reduced-motion: reduce) { .ring { animation-duration: 6s; } }
</style>
</head>
<body>
<main>
  <div class="ring" id="ring"></div>
  <h1 id="title">${t.title}</h1>
  <p id="text" role="status">${t.wait}</p>
  <noscript><p>${t.noscript}</p></noscript>
  <a href="" id="again" hidden>${t.again}</a>
</main>
<script nonce="${nonce}">
  const texts = ${JSON.stringify({ long: t.long, failed: t.failed, database: t.database })};
  const at = (id) => document.getElementById(id);
  const show = (text) => { at("text").textContent = text; };
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  (async () => {
    const start = Date.now();
    while (Date.now() - start < 6 * 60 * 1000) {
      try {
        const res = await fetch("/_tracker/wake", { method: "POST" });
        const state = await res.json();
        if (state.ready) return location.reload();
        if (state.reason) {
          at("title").hidden = true;
          show(state.reason === "failed" ? texts.failed : texts.database);
          break;
        }
      } catch {}
      if (Date.now() - start > 15000) show(texts.long);
      await pause(1500);
    }
    at("ring").hidden = true;
    at("again").hidden = false;
  })();
</script>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "retry-after": "10",
      "content-security-policy":
        `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; ` +
        "frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
  });
}
