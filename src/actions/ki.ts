"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { getDictionary } from "@/lib/i18n";
import { instanceUrl } from "@/lib/instance-url";
import { getActiveLocale } from "@/lib/locale";
import { erlauben, trennen } from "@/lib/ki/dienst";
import { anfrageAus, zurueckZurKi } from "@/lib/ki/oauth";
import { zweiFaktorPflicht } from "@/lib/zwei-faktor";

export type KiStand = { ziel?: string; fehler?: string };

/** „Verbinden“. Alles aus dem Formular wird noch einmal geprüft, auch wohin es danach geht. */
export async function erlaubeKiAction(_vorher: KiStand, form: FormData): Promise<KiStand> {
  const user = await requireUser();
  const t = getDictionary(getActiveLocale());
  if (zweiFaktorPflicht() && !user.zweiFaktor) return { ziel: "/zwei-faktor" };
  const anfrage = anfrageAus(new URLSearchParams(String(form.get("anfrage") ?? "")), instanceUrl());
  if (anfrage === "fremd") return { fehler: t["ki.foreign"] };
  if ("zurueck" in anfrage) return { ziel: anfrage.zurueck };
  const code = await erlauben(user.id, anfrage, form.get("umfang") === "read" ? "read" : "read,write");
  return code ? { ziel: zurueckZurKi(anfrage, instanceUrl(), { code }) } : { fehler: t["ki.off"] };
}

/** „Trennen“, nur die eigenen. */
export async function trenneKiAction(form: FormData): Promise<void> {
  const user = await requireUser();
  await trennen(String(form.get("id") ?? ""), user.id, user.tenantId);
  revalidatePath("/settings/verbindungen");
}
