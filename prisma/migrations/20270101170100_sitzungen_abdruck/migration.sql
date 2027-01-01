-- Anmeldungen stehen nur noch als SHA-256-Abdruck in der Datenbank (src/lib/auth.ts). Wer angemeldet ist, bleibt es: Der Keks
-- im Browser ändert sich nicht, nur was hier daneben steht.

UPDATE "Session" SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex');
