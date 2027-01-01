-- Verbindung einer KI (Claude, ChatGPT) mit dem eigenen Konto (Tarek 01.01.2027, docs/KI-VERBINDEN.md).
-- Rein additiv: eine neue Tabelle, nichts Vorhandenes ändert sich.

-- CreateTable
CREATE TABLE "KiVerbindung" (
    "id" TEXT NOT NULL,
    "anbieter" TEXT NOT NULL,
    "scopes" TEXT NOT NULL DEFAULT 'read',
    "passwort" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeBis" TIMESTAMP(3) NOT NULL,
    "codeZiel" TEXT NOT NULL,
    "codeAufgabe" TEXT NOT NULL,
    "codeBenutzt" TIMESTAMP(3),
    "zugriffHash" TEXT,
    "zugriffBis" TIMESTAMP(3),
    "zugriffAltHash" TEXT,
    "zugriffAltBis" TIMESTAMP(3),
    "erneuernHash" TEXT,
    "erneuernBis" TIMESTAMP(3),
    "erneuernAltHash" TEXT,
    "erneuertAm" TIMESTAMP(3),
    "salz" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "zuletzt" TIMESTAMP(3),
    "beendetAm" TIMESTAMP(3),
    "beendetWeil" TEXT,

    CONSTRAINT "KiVerbindung_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KiVerbindung_codeHash_key" ON "KiVerbindung"("codeHash");
CREATE UNIQUE INDEX "KiVerbindung_zugriffHash_key" ON "KiVerbindung"("zugriffHash");
CREATE UNIQUE INDEX "KiVerbindung_zugriffAltHash_key" ON "KiVerbindung"("zugriffAltHash");
CREATE UNIQUE INDEX "KiVerbindung_erneuernHash_key" ON "KiVerbindung"("erneuernHash");
CREATE UNIQUE INDEX "KiVerbindung_erneuernAltHash_key" ON "KiVerbindung"("erneuernAltHash");
CREATE INDEX "KiVerbindung_userId_idx" ON "KiVerbindung"("userId");
CREATE INDEX "KiVerbindung_tenantId_idx" ON "KiVerbindung"("tenantId");

-- AddForeignKey
ALTER TABLE "KiVerbindung" ADD CONSTRAINT "KiVerbindung_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KiVerbindung" ADD CONSTRAINT "KiVerbindung_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
