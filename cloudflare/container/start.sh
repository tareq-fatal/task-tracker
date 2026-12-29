#!/bin/sh
# Erster Befehl im Container, aufgerufen von src/tracker.ts:
#   start.sh app                           nur die App
#   start.sh prepare <Kopie>               nach jedem Ausliefern: Datenbank sichern, auf
#                                          Stand bringen, erstes Konto anlegen (gibt es
#                                          eins, passiert nichts), dann die App
#   start.sh restore <Kopie> <Sicherung>   ebenso, spielt nach dem Sichern die genannte
#                                          Sicherung zurück
# An den Endcodes 21 bis 24 erkennt tracker.ts, woran es lag.
set -eu

case "$1" in
  app) ;;
  prepare | restore)
    node /app/cloudflare/backup.mjs save "$2" || exit 23
    [ "$1" = prepare ] || node /app/cloudflare/backup.mjs restore "$3" || exit 24
    node /app/.prisma-cli/node_modules/prisma/build/index.js migrate deploy || exit 21
    node /app/cloudflare/bootstrap-admin.cjs || exit 22
    ;;
  *)
    echo "start.sh: unbekannt: $1" >&2
    exit 2
    ;;
esac

# Was nur zum Vorbereiten da war, bekommt die App nicht zu sehen.
unset ADMIN_PASSWORD BACKUP_KEY PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
exec node server.js
