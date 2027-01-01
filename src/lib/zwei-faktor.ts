import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";
import { currentSessionId } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ersatzAbdruck, neueErsatzCodes, neuesGeheimnis, pruefeTotp } from "@/lib/totp";

// Zweiter Faktor an den Konten (docs/ZWEI-FAKTOR.md). Die Anmeldung fragt hier nach, actions/auth.ts.

/** Auf dieser Instanz muss jedes Konto einen haben (TT_ZWEI_FAKTOR=pflicht). */
export const zweiFaktorPflicht = (): boolean => process.env.TT_ZWEI_FAKTOR === "pflicht";

// Das Geheimnis liegt verschlüsselt in der Datenbank. Den Schlüssel dazu hat nur die App, und er passt nur zu dem Konto, für
// das es gedacht ist: Wer allein die Datenbank hat, kommt damit nicht weiter.

const schluessel = (): Buffer => {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET fehlt");
  return Buffer.from(hkdfSync("sha256", secret, "", "zwei-faktor", 32));
};

export function verschliessen(geheimnis: string, fuer: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", schluessel(), iv).setAAD(Buffer.from(fuer));
  return Buffer.concat([iv, c.update(geheimnis, "utf8"), c.final(), c.getAuthTag()]).toString("base64url");
}

/** null, wenn es für jemand anderen gedacht war oder SESSION_SECRET inzwischen ein anderes ist. Dann helfen die Ersatz-Codes. */
export function oeffnen(text: string, fuer: string): string | null {
  const b = Buffer.from(text, "base64url");
  try {
    const d = createDecipheriv("aes-256-gcm", schluessel(), b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(fuer)).setAuthTag(b.subarray(-16));
    return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ── Einrichten ────────────────────────────────────────────────────────────────

/** Ein angefangenes Einrichten gehört der Anmeldung, die es angefangen hat. Keine andere bekommt dasselbe Geheimnis zu sehen. */
const angefangenVon = (id: string): string => `${id} ${currentSessionId()}`;

/** Das Geheimnis für den QR-Code. Neu laden ändert es nicht. null, wenn der zweite Faktor schon an ist: Dann zeigt es niemand mehr. */
export async function einrichten(id: string): Promise<string | null> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id }, select: { totpGeheimnis: true, totpSeit: true } });
  if (user.totpSeit) return null;
  const da = user.totpGeheimnis && oeffnen(user.totpGeheimnis, angefangenVon(id));
  if (da) return da;
  const neu = neuesGeheimnis();
  const { count } = await prisma.user.updateMany({
    where: { id, totpSeit: null, totpGeheimnis: user.totpGeheimnis },
    data: { totpGeheimnis: verschliessen(neu, angefangenVon(id)) },
  });
  return count ? neu : einrichten(id); // im selben Moment hat es jemand geändert
}

type MitFaktor = { id: string; totpGeheimnis: string | null; totpSeit: Date | null; totpZuletzt: number | null };

/** Der erste richtige Code schaltet ein. */
export async function einschalten(user: MitFaktor, eingabe: string): Promise<boolean> {
  const geheimnis = user.totpGeheimnis && oeffnen(user.totpGeheimnis, angefangenVon(user.id));
  const abschnitt = geheimnis ? pruefeTotp(geheimnis, eingabe, null) : null;
  if (!geheimnis || abschnitt === null) return false;
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, totpSeit: null, totpGeheimnis: user.totpGeheimnis },
    data: { totpGeheimnis: verschliessen(geheimnis, user.id), totpSeit: new Date(), totpZuletzt: abschnitt },
  });
  return count === 1;
}

/** Zehn neue Ersatz-Codes, die alten gelten nicht mehr. */
export async function ersatzCodesFuer(id: string): Promise<string[]> {
  const codes = neueErsatzCodes();
  await prisma.user.update({ where: { id }, data: { ersatzCodes: codes.map(ersatzAbdruck) } });
  return codes;
}

export async function ausschalten(id: string): Promise<void> {
  await prisma.user.update({ where: { id }, data: { totpGeheimnis: null, totpSeit: null, totpZuletzt: null, ersatzCodes: [] } });
}

// ── Prüfen ────────────────────────────────────────────────────────────────────

/** Stimmt der Code aus der App oder ein Ersatz-Code? Beide sind danach verbraucht. */
export async function codeStimmt(user: MitFaktor, eingabe: string): Promise<boolean> {
  const geheimnis = user.totpGeheimnis && oeffnen(user.totpGeheimnis, user.id);
  const abschnitt = geheimnis ? pruefeTotp(geheimnis, eingabe, user.totpZuletzt) : null;
  if (abschnitt !== null) {
    // In einem Zug: Von zwei gleichzeitigen Anmeldungen mit demselben Code gewinnt eine.
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, OR: [{ totpZuletzt: null }, { totpZuletzt: { lt: abschnitt } }] },
      data: { totpZuletzt: abschnitt },
    });
    return count === 1;
  }
  const hier = ersatzAbdruck(eingabe);
  const weg = await prisma.$executeRaw`
    UPDATE "User" SET "ersatzCodes" = array_remove("ersatzCodes", ${hier}) WHERE "id" = ${user.id} AND ${hier} = ANY("ersatzCodes")`;
  return weg === 1;
}

const VERSUCHE = 5;
const PAUSE_MS = 15 * 60_000;
const versuche = new Map<string, { zahl: number; bis: number }>();

/**
 * Fünf Fehlversuche je Konto, dann eine Viertelstunde Pause. Gezählt wird vor dem Prüfen, damit hundert Versuche zugleich
 * auch hundert sind. Bis hierher kommt nur, wer das Passwort kennt oder schon angemeldet ist.
 */
export async function mitBremse<F extends string>(id: string, pruefen: () => Promise<F | null>): Promise<F | "GEBREMST" | null> {
  const jetzt = Date.now();
  const v = versuche.get(id);
  const zahl = v && v.bis > jetzt ? v.zahl : 0;
  if (zahl >= VERSUCHE) return "GEBREMST";
  versuche.set(id, { zahl: zahl + 1, bis: jetzt + PAUSE_MS });
  const fehler = await pruefen();
  if (!fehler) versuche.delete(id);
  return fehler;
}
