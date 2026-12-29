# Das Abbild des Trackers und dazu, was nur Cloudflare braucht: Startskript, Sicherung,
# Anlegen des ersten Kontos. Grundlage ist das Dockerfile im Hauptordner, einmal vorher
# gebaut (Befehl in README.md):
#   docker build -t task-tracker:basis …
FROM task-tracker:basis

USER root
# pg_dump muss mindestens so neu sein wie die Datenbank. Neon legt neue mit Postgres 18 an.
RUN apk add --no-cache ca-certificates postgresql19-client
COPY cloudflare/container/ deployment/task-tracker-usb/lib/bootstrap-admin.cjs /app/cloudflare/
# Eigene Zertifizierungsstelle, nur beim Prüf-Lauf mit seiner Wegwerf-Datenbank.
RUN if ls /app/cloudflare/*.crt >/dev/null 2>&1; then \
      mv /app/cloudflare/*.crt /usr/local/share/ca-certificates/ && update-ca-certificates; \
    fi

USER nextjs
# Den Befehl gibt src/tracker.ts beim Start mit. Kein ENTRYPOINT, sonst stünde er doppelt da.
ENTRYPOINT []
CMD ["/app/cloudflare/start.sh", "app"]
