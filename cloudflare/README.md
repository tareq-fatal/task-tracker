# Task-Tracker auf Cloudflare

Der ganze Tracker läuft auf Tareks Cloudflare-Konto unter **tracker.tarekfatal.com**. Er schläft, wenn ihn
niemand benutzt, und wacht beim nächsten Aufruf von selbst auf. Darum kostet er im Alltag nichts über den
vorhandenen 5-$-Tarif hinaus.

```
Browser, Handy, Claude
   │  https
   ▼
Worker „task-tracker“ ......... der Pförtner: prüft jede Anfrage, sperrt innere Wege
   │  innen, ohne öffentliche Adresse
   ▼
ein Container ................. der Tracker aus dem Dockerfile im Hauptordner
   │                 │
   ▼                 ▼
Neon, Frankfurt     R2, EU .... Anhänge und verschlüsselte Sicherungen
(Datenbank)
```

| Datei | Aufgabe |
| --- | --- |
| `src/index.ts` | der Pförtner: Bremsen, Sperren, Schutz-Kopfzeilen, täglicher Lauf |
| `src/rules.ts` | seine Regeln, ohne Netz prüfbar (`test/rules.test.ts`) |
| `../src/lib/ki/oauth.ts` | wie sich eine KI anmeldet: Das beantwortet der Pförtner selbst, ohne jemanden zu wecken |
| `src/tracker.ts` | weckt den Container, lässt Zeitaufgaben laufen, sichert, legt ihn schlafen |
| `src/storage.ts` | Ablage in R2, nur aus dem Container erreichbar |
| `src/waiting-page.ts` | die Seite „Der Tracker wacht auf“ |
| `container/` | Startskript und Sicherung im Container |
| `wrangler.jsonc` | Einstellungen für Cloudflare |
| `test/run.mjs` | der Prüf-Lauf: alles einmal benutzt wie von einem Menschen |

## Einmal einrichten (macht Tarek)

Drei Werte, eingetragen bei GitHub unter
[Settings → Secrets and variables → Actions → New repository secret](https://github.com/tareq-fatal/task-tracker/settings/secrets/actions).
Sie stehen danach nur dort und bei Cloudflare, nie in diesem Repo und nie in einem Chat.

| Name | Was hineinkommt |
| --- | --- |
| `DATABASE_URL` | Neon → neues Projekt `task-tracker` in **AWS Europe (Frankfurt)** → **Connect** → die Adresse kopieren, so wie sie dort steht |
| `CLOUDFLARE_API_TOKEN` | ein eigener Schlüssel nur für diesen Zweck, Rechte siehe unten |
| `ADMIN_PASSWORD` | ein langes Passwort (mindestens 16 Zeichen) aus dem Passwort-Manager. Damit meldet sich `admin` das erste Mal an, **und es ist der Schlüssel der Sicherungen**. Also dort aufheben, auch wenn das Anmelde-Passwort später geändert wird |

Rechte des Cloudflare-Schlüssels, mehr braucht er nicht:

- Konto: Workers Scripts **Edit**, Containers **Edit**, Workers R2 Storage **Edit**, Account Settings **Read**
- Zone `tarekfatal.com`: Workers Routes **Edit**, Zone **Read**

[Dieser Link](https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22containers%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_r2%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22workers_routes%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22zone%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=Task-Tracker)
füllt sie bei Cloudflare schon aus. Bitte nachsehen, ob „Containers“ wirklich dabei ist.

R2 muss im Cloudflare-Konto einmal eingeschaltet sein (Menü **R2 Object Storage**; 10 GB sind frei).

## Ausliefern

```bash
gh workflow run cloudflare.yml --ref claude/cloudflare -f aufgabe=ausliefern
```

oder bei GitHub: **Actions → Cloudflare (tracker.tarekfatal.com) → Run workflow**. Der Ablauf prüft die drei Werte
und die Datenbank, baut das Abbild, legt beim ersten Mal den Speicher an, liefert aus, weckt den Tracker und sieht
von außen nach, ob er läuft und dicht ist (`test/live.mjs`). Beim ersten Start danach

1. wird die Datenbank gesichert,
2. werden neue Migrationen eingespielt,
3. wird das Konto `admin` angelegt, falls es noch keines gibt.

Ein Push auf den Zweig liefert **nichts** aus, er startet nur den Prüf-Lauf mit erfundenen Daten.

## Das erste Mal anmelden

Benutzer `admin` mit dem Startpasswort. Der Tracker verlangt dann sofort einen zweiten Faktor: QR-Code mit der
Authenticator-App scannen, die sechs Ziffern eingeben, die zehn Ersatz-Codes im Passwort-Manager speichern. Ohne ihn geht
es für kein Konto weiter. Handy verloren: [docs/ZWEI-FAKTOR.md](../docs/ZWEI-FAKTOR.md).

## Mit Claude verbinden

Danach im Tracker unter **Einstellungen → Mit Claude verbinden** die Adresse kopieren und bei Claude
eintragen. Danach kennt Claude die Aufgaben in jedem Gespräch. Einzelheiten und Schutz: [docs/KI-VERBINDEN.md](../docs/KI-VERBINDEN.md).

## Nachsehen

```bash
gh workflow run cloudflare.yml --ref claude/cloudflare -f aufgabe=nachsehen
```

Ändert nichts. Prüft von außen, ob der Tracker läuft und dicht ist, und ob es von heute oder gestern eine Sicherung
gibt. Protokolle von Worker und Container: Cloudflare → **Workers & Pages → task-tracker → Logs**.

## Der Weg zurück

**Eine Auslieferung war schlecht:** `git revert <Commit>`, schieben, wieder ausliefern. Hat sie auch die Datenbank
umgebaut, dabei gleich die Sicherung von davor angeben (nächster Punkt).

**Die Daten sind kaputt:** eine Sicherung zurückspielen.

```bash
gh workflow run cloudflare.yml --ref claude/cloudflare -f aufgabe=ausliefern -f sicherung=2026-12-30
```

Gesichert wird jeden Morgen um 5:10 Uhr, im Sommer 6:10 (Name = Datum), und vor jedem Ausliefern (`<Datum>-<Uhrzeit>-vor-dem-ausliefern`),
aufgehoben 14 Tage. Alle Namen stehen bei Cloudflare unter **R2 → task-tracker → sicherung/**. Vor dem Zurückspielen
wird der jetzige Inhalt noch einmal gesichert, und eingespielt wird ganz oder gar nicht.

**Eine Sicherung auf dem eigenen Rechner öffnen:** Datei bei R2 herunterladen, dann

```bash
BACKUP_KEY='das Startpasswort' node cloudflare/container/backup.mjs decrypt 2026-12-30.ttb > tracker.sql
```

**Alles abschalten:** Cloudflare → **Workers & Pages → task-tracker → Settings → Delete**. Datenbank (Neon) und
Anhänge (R2) bleiben dabei liegen. Der Tracker läuft mit beiden auch auf jedem anderen Server mit Docker weiter.

## Kosten

Preise vom 29.12.2026. Abgerechnet wird nur, solange der Container wach ist.

| | im 5-$-Tarif enthalten | reicht hier für |
| --- | --- | --- |
| Speicher (0,5 GiB) | 25 GiB-Stunden im Monat | 50 wache Stunden |
| Platte (2 GB) | 200 GB-Stunden | 100 wache Stunden |
| Rechenzeit, nur bei Arbeit | 375 vCPU-Minuten | rund 4000 Mal aufwachen |
| R2 | 10 GB | Anhänge und Sicherungen |

Er bleibt nach dem letzten Klick 10 Minuten wach. Eine Stunde Arbeit am Tag in zwei Sitzungen sind rund 40 wache Stunden
im Monat: **0 $**. Jede Stunde über 50 kostet etwa einen halben Cent. Hielte ihn jemand Tag und Nacht wach, wären
es rund 3,40 $ im Monat. Neon ist kostenlos bis 1 GB Daten und 100 Rechenstunden im Monat.

## Sicherheit

- **Wer nicht angemeldet ist, kommt nur bis zur Anmeldeseite.** Der Pförtner merkt sich jede Anmeldung, die er hat
  entstehen sehen (als Prüfsumme). Ein erfundener Keks erreicht die App nie. Danach prüft die App noch einmal selbst.
- **Passwort und zweiter Faktor, für jedes Konto.** Das Geheimnis dazu liegt verschlüsselt in der Datenbank, von
  Anmeldungen und Ersatz-Codes steht dort nur ein Abdruck. Wer allein die Datenbank hat, kann sich damit nicht anmelden.
- Keine Selbst-Anmeldung, keine Beispielkonten, keine Zugangsdaten auf der Anmeldeseite.
- Bremse gegen Raten, für Passwort und Code: 5 Fehlversuche, dann 15 Minuten Pause, dazu eine Bremse je Adresse am Rand.
- Zeitaufgaben, Abgleich, Bot, Wandanzeige und API-Beschreibung gibt es von außen nicht (404). Der Container hat keine
  öffentliche Adresse.
- Verbindung zur Datenbank nur verschlüsselt und nur mit geprüftem Zertifikat.
- Sicherungen sind mit AES-256 verschlüsselt. Der Container kann sie schreiben, aber weder überschreiben noch löschen.
- Suchmaschinen werden abgewiesen (`noindex`, `robots.txt`).
- Der Ablauf bei GitHub benutzt nur Bausteine von GitHub selbst, auf eine feste Fassung genagelt, und gibt Geheimnisse
  nur an die Schritte, die sie brauchen. Dieses Repo ist öffentlich, seine Protokolle also auch.

Offen:

- **Next.js 14 wird nicht mehr gepflegt** und hat bekannte Lücken. Die gefährlichen Stellen (Bildverkleinerung,
  WebSocket) sperrt der Pförtner ganz, alles hinter der Anmeldung ist für Fremde zu. Übrig bleibt, dass jemand den
  Tracker mit präparierten Anfragen vorübergehend lahmlegen könnte. Der Umstieg auf eine gepflegte Fassung ist ein
  eigenes Paket.
- `jspdf` und `xlsx` haben ebenfalls Meldungen, die einen Umbau brauchen. Sie arbeiten nur mit Daten angemeldeter
  Personen.

## Prüfen

```bash
cd cloudflare
npm ci --ignore-scripts
npm test && npm run types      # die Regeln, in Sekunden
npm run image                  # Abbild des Trackers, einige Minuten
npm run pruefen                # der ganze Aufbau mit Wegwerf-Datenbank; braucht Docker und Chrome
```

Dasselbe läuft bei jedem Push auf GitHub. Der Prüf-Lauf meldet sich an, legt eine Aufgabe an, hängt ein Bild an, tötet
den Container, lässt ihn einschlafen und aufwachen, sichert, löscht alle Aufgaben, spielt die Sicherung zurück und
öffnet sie zuletzt von Hand. Bilder davon liegen als „pruefung“ am Lauf.

## Gut zu wissen

- Die Container-Art `durable_object` ist bei Cloudflare noch in der öffentlichen Beta. Die ältere Art ist aber schon
  abgekündigt, und umschalten geht später nicht.
- Gebaut wird mit Node 22 (Pflege bis April 2027), weil Node 20 keine Sicherheitsflicken mehr bekommt. Ändern:
  `NODE_IMAGE` in `package.json`.
- `pg_dump` im Abbild muss mindestens so neu sein wie die Datenbank (jetzt: 19, Neon legt neue mit 18 an).
- Alte Abbilder sammeln sich bei Cloudflare (450 MB je Auslieferung, 50 GB frei): `npx wrangler containers images list`.
