"use server";

import { revalidatePath } from "next/cache";
import { destroyOtherSessions, requireUser, verifyPasswordOf } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ausschalten, codeStimmt, einschalten, ersatzCodesFuer, mitBremse } from "@/lib/zwei-faktor";

/** `codes`: die Ersatz-Codes, genau dieses eine Mal im Klartext. */
export type ZweiFaktorStand = { codes?: string[]; fehler?: "PASSWORT" | "CODE" | "GEBREMST" };

/** Passwort und Code noch einmal, bevor sich etwas ändert. Beim ersten Mal schaltet der richtige Code den zweiten Faktor ein. */
async function pruefen(id: string, form: FormData): Promise<ZweiFaktorStand["fehler"] | null> {
  return mitBremse(id, async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    if (!(await verifyPasswordOf(user, String(form.get("password") ?? "")))) return "PASSWORT" as const;
    const code = String(form.get("code") ?? "");
    return (await (user.totpSeit ? codeStimmt(user, code) : einschalten(user, code))) ? null : ("CODE" as const);
  });
}

/** Einschalten, oder neue Ersatz-Codes holen. Andere Anmeldungen enden, falls schon jemand drin ist. */
export async function zweiFaktorAnAction(_vorher: ZweiFaktorStand, form: FormData): Promise<ZweiFaktorStand> {
  const { id } = await requireUser();
  const fehler = await pruefen(id, form);
  if (fehler) return { fehler };
  await destroyOtherSessions(id);
  return { codes: await ersatzCodesFuer(id) };
}

/** Ausschalten. Wo er Pflicht ist, richtet man ihn danach gleich neu ein, zum Beispiel auf einem neuen Handy. */
export async function zweiFaktorAusAction(_vorher: ZweiFaktorStand, form: FormData): Promise<ZweiFaktorStand> {
  const { id, zweiFaktor } = await requireUser();
  if (!zweiFaktor) return {};
  const fehler = await pruefen(id, form);
  if (fehler) return { fehler };
  await ausschalten(id);
  revalidatePath("/zwei-faktor");
  return {};
}
