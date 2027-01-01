-- Zweiter Faktor bei der Anmeldung (Tarek 29.12.2026: „immer eine maximale Sicherheit“, docs/ZWEI-FAKTOR.md).
-- Rein additiv. Ohne Einrichten ändert sich für kein Konto etwas.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "totpGeheimnis" TEXT,
ADD COLUMN "totpSeit" TIMESTAMP(3),
ADD COLUMN "totpZuletzt" INTEGER,
ADD COLUMN "ersatzCodes" TEXT[] DEFAULT ARRAY[]::TEXT[];
