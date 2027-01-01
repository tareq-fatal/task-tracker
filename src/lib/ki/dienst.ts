import "server-only";
import { createHash, randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseScopes } from "@/lib/api-token";
import type { McpContext } from "@/lib/mcp/auth";
import { istSchluessel, VORSATZ, type Anfrage } from "./oauth";
import type { Anbieter } from "./anbieter";

// Die Verbindungen einer KI mit einem Konto: zustimmen, Einmalcode gegen Schlüssel tauschen, erneuern, trennen, prüfen.
//
// In der Datenbank steht von jedem Geheimnis nur der SHA-256-Abdruck. Eine Verbindung gehört einem Menschen und seinem
// Mandanten und kann nie mehr als er. Sie endet sofort, wenn er sie trennt, sein Passwort ändert, gesperrt wird oder den
// Mandanten wechselt, und wenn ein verbrauchter Schlüssel noch einmal auftaucht: Dann hat ihn jemand mitgelesen.

const MINUTE = 60_000;
const CODE_MS = 5 * MINUTE;
const ZUGRIFF_MS = 60 * MINUTE;
const ERNEUERN_MS = 60 * 24 * 60 * MINUTE;
/** So lange bekommt derselbe Aufruf dieselbe Antwort, falls die erste unterwegs verloren ging. */
const NOCHMAL_MS = MINUTE;

export type Umfang = "read" | "read,write";
export type Schluessel = { zugriff: string; erneuern: string; giltSekunden: number; umfang: string };
type Grund = "getrennt" | "verdacht" | "abgelaufen" | "passwort" | "konto" | "mandant";

const abdruck = (x: string): string => createHash("sha256").update(x, "utf8").digest("hex");
const ausgedacht = (art: keyof typeof VORSATZ): string => VORSATZ[art] + randomBytes(32).toString("base64url");
const abgeleitet = (art: "zugriff" | "erneuern", salz: string, alt: string): string =>
  VORSATZ[art] + createHash("sha256").update(`${salz}:${art}:${alt}`, "utf8").digest("base64url");
const in_ = (ms: number): Date => new Date(Date.now() + ms);

const MIT_KONTO = {
  user: {
    select: {
      id: true,
      name: true,
      username: true,
      role: true,
      locale: true,
      tenantId: true,
      passwordHash: true,
      deactivatedAt: true,
    },
  },
  tenant: { select: { id: true, slug: true, name: true, keineExterneKi: true } },
} satisfies Prisma.KiVerbindungInclude;
type Verbindung = Prisma.KiVerbindungGetPayload<{ include: typeof MIT_KONTO }>;

/** Warum diese Verbindung nicht mehr gelten darf, null wenn alles in Ordnung ist. */
function hindernis(v: Verbindung): Grund | null {
  if (v.user.deactivatedAt || v.user.tenantId !== v.tenantId) return "konto";
  if (v.tenant.keineExterneKi) return "mandant";
  return abdruck(v.user.passwordHash) === v.passwort ? null : "passwort";
}

async function beenden(wo: Prisma.KiVerbindungWhereInput, weil: Grund): Promise<number> {
  const { count } = await prisma.kiVerbindung.updateMany({
    where: { ...wo, beendetAm: null },
    data: { beendetAm: new Date(), beendetWeil: weil },
  });
  return count;
}

/** Der Mensch hat zugestimmt: ein Einmalcode für die KI. null, wenn sein Mandant keine Verbindung erlaubt. */
export async function erlauben(userId: string, anfrage: Anfrage, umfang: Umfang): Promise<string | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, deactivatedAt: null },
    select: { passwordHash: true, tenantId: true, tenant: { select: { keineExterneKi: true } } },
  });
  if (!user || user.tenant.keineExterneKi) return null;
  // Angefangenes, das nie eingelöst wurde, muss nicht liegen bleiben.
  await prisma.kiVerbindung.deleteMany({ where: { userId, tenantId: user.tenantId, erneuernHash: null, codeBis: { lt: new Date() } } });
  const code = ausgedacht("code");
  await prisma.kiVerbindung.create({
    data: {
      anbieter: anfrage.anbieter,
      scopes: umfang,
      userId,
      tenantId: user.tenantId,
      passwort: abdruck(user.passwordHash),
      codeHash: abdruck(code),
      codeBis: in_(CODE_MS),
      codeZiel: anfrage.ziel,
      codeAufgabe: anfrage.aufgabe,
    },
  });
  return code;
}

/** Einmalcode gegen Schlüssel. */
export async function einloesen(e: { code: string; anbieter: Anbieter; ziel: string; pruefwort: string }): Promise<Schluessel | null> {
  const codeHash = abdruck(e.code);
  // In einem Zug, damit von zwei gleichzeitigen Aufrufen nur einer den Code bekommt.
  const { count } = await prisma.kiVerbindung.updateMany({
    where: { codeHash, codeBenutzt: null, beendetAm: null, codeBis: { gt: new Date() } },
    data: { codeBenutzt: new Date() },
  });
  const v = await prisma.kiVerbindung.findUnique({ where: { codeHash }, include: MIT_KONTO });
  if (!v) return null;
  const passt =
    v.anbieter === e.anbieter &&
    v.codeZiel === e.ziel &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(e.pruefwort) &&
    createHash("sha256").update(e.pruefwort, "utf8").digest("base64url") === v.codeAufgabe;
  const weil = count === 0 ? (v.codeBenutzt ? "verdacht" : "abgelaufen") : passt ? hindernis(v) : "verdacht";
  if (weil) {
    await beenden({ id: v.id }, weil);
    return null;
  }
  const [zugriff, erneuern] = [ausgedacht("zugriff"), ausgedacht("erneuern")];
  await prisma.kiVerbindung.update({
    where: { id: v.id },
    data: {
      zugriffHash: abdruck(zugriff),
      zugriffBis: in_(ZUGRIFF_MS),
      erneuernHash: abdruck(erneuern),
      erneuernBis: in_(ERNEUERN_MS),
      salz: randomBytes(32).toString("hex"),
      zuletzt: new Date(),
    },
  });
  return { zugriff, erneuern, giltSekunden: ZUGRIFF_MS / 1000, umfang: v.scopes };
}

/** Jede Erneuerung gilt einmal. Die neuen Schlüssel ergeben sich aus der alten, darum bekommt ein Wiederholer dieselben. */
export async function erneuern(alt: string, anbieter: Anbieter): Promise<Schluessel | null> {
  const hier = abdruck(alt);
  const wo = { anbieter, beendetAm: null, OR: [{ erneuernHash: hier }, { erneuernAltHash: hier }] };
  const v = await prisma.kiVerbindung.findFirst({ where: wo, include: MIT_KONTO });
  if (!v?.salz || !v.erneuernBis) return null;
  const weil = hindernis(v) ?? (v.erneuernHash === hier && v.erneuernBis < new Date() ? "abgelaufen" : null);
  if (weil) {
    await beenden({ id: v.id }, weil);
    return null;
  }
  const [zugriff, naechster] = [abgeleitet("zugriff", v.salz, alt), abgeleitet("erneuern", v.salz, alt)];
  if (v.erneuernHash === hier) {
    const { count } = await prisma.kiVerbindung.updateMany({
      where: { id: v.id, erneuernHash: hier, beendetAm: null },
      data: {
        zugriffAltHash: v.zugriffHash,
        zugriffAltBis: new Date(Math.min(v.zugriffBis?.getTime() ?? 0, Date.now() + 5 * MINUTE)),
        zugriffHash: abdruck(zugriff),
        zugriffBis: in_(ZUGRIFF_MS),
        erneuernAltHash: hier,
        erneuernHash: abdruck(naechster),
        erneuernBis: in_(ERNEUERN_MS),
        erneuertAm: new Date(),
        zuletzt: new Date(),
      },
    });
    if (count === 1) return { zugriff, erneuern: naechster, giltSekunden: ZUGRIFF_MS / 1000, umfang: v.scopes };
  }
  // Schon verbraucht: gerade eben vom selben Aufruf, oder von jemand anderem?
  const jetzt = await prisma.kiVerbindung.findFirst({
    where: { id: v.id, beendetAm: null, erneuernAltHash: hier, erneuernHash: abdruck(naechster), erneuertAm: { gt: in_(-NOCHMAL_MS) } },
    select: { zugriffBis: true },
  });
  if (!jetzt?.zugriffBis) {
    await beenden({ id: v.id }, "verdacht");
    return null;
  }
  const rest = Math.max(1, Math.floor((jetzt.zugriffBis.getTime() - Date.now()) / 1000));
  return { zugriff, erneuern: naechster, giltSekunden: rest, umfang: v.scopes };
}

/** Die KI meldet sich selbst ab, mit einem ihrer Schlüssel. */
export async function abmelden(schluessel: string): Promise<void> {
  const hier = abdruck(schluessel);
  if (istSchluessel("zugriff", schluessel)) await beenden({ zugriffHash: hier }, "getrennt");
  if (istSchluessel("erneuern", schluessel)) await beenden({ erneuernHash: hier }, "getrennt");
}

/** Wer ist das? null bei allem, was nicht (mehr) gilt. Derselbe Ausweis wie bei lib/mcp/auth.ts. */
export async function werIstDas(schluessel: string): Promise<McpContext | null> {
  const hier = abdruck(schluessel);
  const v = await prisma.kiVerbindung.findFirst({
    where: { beendetAm: null, OR: [{ zugriffHash: hier }, { zugriffAltHash: hier }] },
    include: MIT_KONTO,
  });
  const bis = v?.zugriffHash === hier ? v.zugriffBis : v?.zugriffAltBis;
  if (!v || !bis || bis < new Date()) return null;
  const weil = hindernis(v);
  if (weil) {
    await beenden({ id: v.id }, weil);
    return null;
  }
  if (!v.zuletzt || Date.now() - v.zuletzt.getTime() > MINUTE) {
    void prisma.kiVerbindung.update({ where: { id: v.id }, data: { zuletzt: new Date() } }).catch(() => {});
  }
  const { id, name, username, role, locale } = v.user;
  return {
    user: { id, name, username, role, locale },
    tenant: { id: v.tenant.id, slug: v.tenant.slug, name: v.tenant.name },
    scopes: parseScopes(v.scopes),
    tokenId: v.id,
  };
}

/** Die offenen Verbindungen eines Menschen, für seine Einstellungen. */
export const verbindungen = (userId: string, tenantId: string) =>
  prisma.kiVerbindung.findMany({
    where: { userId, tenantId, beendetAm: null, erneuernBis: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true, anbieter: true, scopes: true, createdAt: true, zuletzt: true },
  });

export const trennen = (id: string, userId: string, tenantId: string): Promise<number> =>
  beenden({ id, userId, tenantId }, "getrennt");
