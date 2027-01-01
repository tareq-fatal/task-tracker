# Zweiter Faktor bei der Anmeldung

Zum Passwort kommt ein Code aus einer Authenticator-App (Passwörter-App auf dem iPhone, Google Authenticator, Microsoft
Authenticator, 1Password, Aegis …). Wer nur das Passwort kennt, kommt nicht hinein. Wunsch von Tarek, 29.12.2026: „immer eine
maximale Sicherheit“.

Jeder kann ihn unter **Einstellungen → Zwei-Faktor-Anmeldung** einschalten. Mit `TT_ZWEI_FAKTOR=pflicht` muss ihn jedes Konto
haben: Nach der ersten Anmeldung kommt man nur bis zur Seite, auf der man ihn einrichtet. So läuft es auf Cloudflare.

## So benutzt man ihn

1. Den QR-Code mit der Authenticator-App scannen. Auf dem Handy selbst: **Authenticator-App auf diesem Gerät öffnen**.
2. Das eigene Passwort und die sechs Ziffern aus der App eingeben, **Einschalten**.
3. Die zehn **Ersatz-Codes** im Passwort-Manager speichern. Sie stehen nur dieses eine Mal da, und jeder gilt einmal.

Beim Anmelden fragt der Tracker danach zuerst nach dem Passwort, dann nach dem Code. Ein neues Handy richtet man auf derselben
Seite ein, mit einem Code vom alten oder einem Ersatz-Code.

## Handy weg

1. Mit einem **Ersatz-Code** anmelden, dann **Neues Handy einrichten**.
2. Auch die Ersatz-Codes sind weg: Ein Admin setzt den zweiten Faktor in der Benutzerliste zurück (Schild mit Strich).
3. Der einzige Admin selbst hat nichts mehr: Diese Zeile dort ausführen, wo die Datenbank liegt (Neon → **SQL Editor**). Danach
   genügt einmal das Passwort, und der Tracker lässt ihn gleich neu einrichten.

```sql
UPDATE "User" SET "totpGeheimnis" = NULL, "totpSeit" = NULL, "totpZuletzt" = NULL, "ersatzCodes" = '{}' WHERE "username" = 'admin';
```

## Wie es gebaut ist

| | |
| --- | --- |
| `src/lib/totp.ts` | Codes nach RFC 6238 (SHA-1, 6 Ziffern, 30 Sekunden, das können alle Apps) und Ersatz-Codes, ohne Datenbank |
| `src/lib/zwei-faktor.ts` | einrichten, prüfen, ausschalten, Bremse |
| `src/actions/auth.ts` | die Anmeldung fragt hier nach dem Code |
| `src/app/zwei-faktor/` | die Seite dazu |
| Migration `20270101170000_zwei_faktor` | vier neue Spalten an `User`, sonst ändert sich nichts |

- **Jeder Code gilt einmal.** Der zuletzt benutzte Zeitabschnitt steht am Konto, und er wird in einem Zug geprüft und gesetzt:
  Von zwei Anmeldungen mit demselben Code gewinnt eine.
- **Fünf falsche Codes, dann 15 Minuten Pause** für dieses Konto, egal von welcher Adresse. Bis dahin kommt nur, wer das Passwort
  schon kennt.
- **Die Datenbank allein hilft niemandem.** Das Geheimnis liegt mit AES-256-GCM verschlüsselt darin, der Schlüssel kommt aus
  `SESSION_SECRET` und passt nur zu diesem einen Konto. Von Ersatz-Codes (80 Bit) und Anmeldungen steht dort nur ein Abdruck.
- Ändert sich `SESSION_SECRET`, lässt sich das Geheimnis nicht mehr öffnen. Die Ersatz-Codes gelten weiter, sie hängen nicht daran.
- Ein angefangenes Einrichten gehört zu der Anmeldung, die es angefangen hat. Ist der zweite Faktor einmal an, zeigt ihn die Seite
  nie wieder.
- Ein- und Ausschalten und neue Ersatz-Codes brauchen Passwort **und** Code. Beim Einschalten enden alle anderen Anmeldungen.
- Ein Einladungslink ersetzt ein vergessenes Passwort, nicht den zweiten Faktor: Wer ihn hat, landet danach auf der
  Anmeldeseite.
- Schlüssel für Programme (`tt_mcp_…`) und verbundene KI fragen nicht nach einem Code. Anlegen kann sie nur, wer angemeldet ist.
- Anmelden über Google oder Microsoft (SSO) fragt nicht danach, dort zählt deren eigener zweiter Faktor. Ein reines SSO-Konto hat
  hier kein Passwort und kann ihn nicht einrichten. `TT_ZWEI_FAKTOR=pflicht` darum nur setzen, wo sich alle mit Passwort anmelden.

Geprüft in `src/lib/totp.test.ts` (Beispiele aus dem RFC), `src/lib/zwei-faktor.test.ts` und im Prüf-Lauf
`cloudflare/test/run.mjs` mit Browser und echtem Postgres.
