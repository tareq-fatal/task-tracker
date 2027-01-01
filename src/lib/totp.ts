// Zweiter Faktor: sechs Ziffern aus einer Authenticator-App (RFC 6238, SHA-1, 30 Sekunden) und Ersatz-Codes für den Fall,
// dass das Handy weg ist (docs/ZWEI-FAKTOR.md). Ohne Datenbank und ohne „server-only“, damit alles prüfbar ist.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";

const SCHRITT_MS = 30_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32(bytes: Buffer): string {
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((x) => ALPHABET[parseInt(x.padEnd(5, "0"), 2)]).join("");
}

function ausBase32(text: string): Buffer {
  const bits = [...text].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((x) => parseInt(x, 2)));
}

/** 160 Bit, wie RFC 4226 es empfiehlt. */
export const neuesGeheimnis = (): string => base32(randomBytes(20));

/** Der Code eines Zeitabschnitts (RFC 4226, 5.3). */
export function totp(geheimnis: string, abschnitt: number): string {
  const zaehler = Buffer.alloc(8);
  zaehler.writeBigUInt64BE(BigInt(abschnitt));
  const h = createHmac("sha1", ausBase32(geheimnis)).update(zaehler).digest();
  const ab = h[19] & 15;
  return String((h.readUInt32BE(ab) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export const abschnittVon = (ms: number): number => Math.floor(ms / SCHRITT_MS);

const gleich = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Passt der Code? Dann der Zeitabschnitt, sonst null. Eine halbe Minute vor und zurück ist erlaubt, falls eine Uhr falsch geht.
 * Jeder Code gilt einmal: Was nicht neuer ist als der zuletzt benutzte, zählt nicht (RFC 6238, 5.2).
 */
export function pruefeTotp(geheimnis: string, eingabe: string, zuletzt: number | null, jetzt = Date.now()): number | null {
  const code = eingabe.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) return null;
  const hier = abschnittVon(jetzt);
  return [hier, hier - 1, hier + 1].find((n) => n > (zuletzt ?? -1) && gleich(totp(geheimnis, n), code)) ?? null;
}

/** Was im QR-Code steht. Leerzeichen als %20: Ein „+“ zeigen manche Apps so an. */
export function otpauth(geheimnis: string, konto: string, wo: string): string {
  const name = encodeURIComponent(wo);
  return `otpauth://totp/${name}:${encodeURIComponent(konto)}?secret=${geheimnis}&issuer=${name}`;
}

/** Zehn Ersatz-Codes zu je 80 Bit, in Vierergruppen zum Abschreiben. So lang, dass auch ein Abdruck nichts verrät. */
export const neueErsatzCodes = (): string[] =>
  Array.from({ length: 10 }, () => (base32(randomBytes(10)).toLowerCase().match(/.{4}/g) ?? []).join("-"));

/** So steht ein Ersatz-Code in der Datenbank. Groß, klein und Striche sind beim Eintippen egal. */
export const ersatzAbdruck = (code: string): string =>
  createHash("sha256").update(code.toLowerCase().replace(/[^a-z2-7]/g, ""), "utf8").digest("hex");
