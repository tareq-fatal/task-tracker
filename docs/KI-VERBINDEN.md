# Claude oder ChatGPT verbinden

Ein Mensch verbindet seine eigene KI mit seinem Konto im Tracker. Danach kennt sie seine Projekte, Aufgaben und das
Projekt-Wissen in **jedem** Gespräch, auch am Handy, und kann dort weiterschreiben.
Anlass: Tarek, 30.12.2026 („ich brauche Task-Tracker, weil du vergisst solche Sachen“) und 01.01.2027.

Für Claude Code auf dem eigenen Rechner gibt es daneben weiter den Weg mit festem Token: [MCP.md](MCP.md).

## Einrichten

Im Tracker unter **Einstellungen → Mit Claude verbinden** steht die Adresse zum Kopieren (`https://<Tracker>/mcp`) und was
man damit bei Claude tut. Auf derselben Seite lässt sich jede Verbindung wieder trennen, das wirkt sofort.

## Was die KI darf

| Darf | Darf nie |
| --- | --- |
| alles lesen, was der Mensch sieht: Projekte, Aufgaben, Schritte, Kommentare, Wissen, Personen seines Mandanten | mehr als der Mensch, oder in einen anderen Mandanten |
| Aufgaben, Schritte, Kommentare, Verknüpfungen, Projekte, Wissen und Entscheidungen anlegen und ändern, wenn „Lesen und ändern“ gewählt ist | löschen, Benutzer verwalten, Projekte verbergen, Anhänge laden |
| | Zugangsdaten speichern: Das Wissen lehnt sie ab, die Anleitung verbietet sie überall |

Jede Änderung steht unter dem Namen des Menschen im Verlauf. Ein Mandant mit `keineExterneKi` kann nichts verbinden, und
schon bestehende Verbindungen enden, sobald der Schalter umgelegt wird.

## Der Weg

```
Claude ──POST /mcp──────────────▶ 401, „hier geht es zur Anmeldung“
Claude ──/.well-known/…, /api/verbinden/register──▶ Adressen und Kennung
Mensch ──/verbinden─────────────▶ anmelden, lesen, „Verbinden“ ──▶ Einmalcode zurück zu Claude
Claude ──/api/verbinden/token───▶ Zugriff (1 Stunde) und Erneuerung (60 Tage)
Claude ──POST /mcp──────────────▶ Werkzeuge: dieselben Operationen wie POST /api/mcp (src/lib/mcp/ops.ts)
```

Protokoll: MCP `2026-07-28` (ohne Sitzung) und die älteren Fassungen mit `initialize` ab `2025-03-26`.
Anmeldung: OAuth 2.1 mit PKCE, Dynamic Client Registration ohne Speichern.

Auf Cloudflare beantwortet der Pförtner die ersten beiden Zeilen selbst (`ohneDatenbank()`), damit nicht jede Nachfrage
den schlafenden Container weckt. Ein Aufruf mit gültig aussehendem Schlüssel weckt ihn und wartet.

## Schutz

- **Wer sich verbinden darf**, steht in `src/lib/ki/anbieter.ts`. Der Einmalcode geht nur an deren Adressen. So kann sich
  niemand als „Claude“ ausgeben und den Schlüssel an die eigene Adresse schicken lassen.
- **Schlüssel** sind 256 Bit Zufall, in der Datenbank steht nur ihr SHA-256. Der Einmalcode gilt fünf Minuten und einmal.
- **Jede Erneuerung gilt einmal.** Taucht eine verbrauchte später als eine Minute noch einmal auf, endet die Verbindung:
  Dann hat sie jemand mitgelesen. Innerhalb der Minute bekommt derselbe Aufruf dieselbe Antwort, falls die erste unterwegs
  verloren ging.
- **Die Verbindung endet sofort**, wenn der Mensch sie trennt, sein Passwort ändert, gesperrt wird oder den Mandanten
  wechselt.
- **Ein Schlüssel öffnet nur `/mcp`**, weder die Oberfläche noch `POST /api/mcp`.
- Bremse: 400 Aufrufe in fünf Minuten je Verbindung.
- **Bleibt offen:** Schickt jemand einem Menschen einen fertigen Anmelde-Link und er tippt auf „Verbinden“, muss der
  Anbieter merken, dass die Anmeldung nicht aus diesem Browser kam (`state`). Die Seite fragt darum ausdrücklich, ob man das
  gerade selbst begonnen hat.

## Dateien

| Wo | Was |
| --- | --- |
| `src/lib/ki/anbieter.ts` | wer sich verbinden darf |
| `src/lib/ki/oauth.ts` | Auskunft, Kennung, Prüfung der Anfrage; ohne Node, auch der Pförtner liest sie |
| `src/lib/ki/dienst.ts` | Verbindungen: zustimmen, einlösen, erneuern, trennen, prüfen (Tabelle `KiVerbindung`) |
| `src/lib/ki/protokoll.ts`, `src/app/mcp/route.ts` | das Protokoll und die Adresse |
| `src/lib/ki/werkzeuge.ts` | Anleitung und Werkzeuge für die KI |
| `src/app/verbinden/`, `src/app/(app)/settings/verbindungen/` | zustimmen, ansehen, trennen |

**Neue Operation auch für die KI:** in `werkzeuge.ts` eintragen. `mcp.test.ts` vergleicht Name, Recht und Felder mit
`ops.ts`. **Neuer Anbieter:** Adresse in `anbieter.ts`.

## Prüfen

`npx vitest run src/lib/ki`. Den ganzen Weg mit Browser und echter Datenbank geht der Prüf-Lauf auf GitHub
(`cloudflare/test/run.mjs`, Schritt „Claude verbinden“).
