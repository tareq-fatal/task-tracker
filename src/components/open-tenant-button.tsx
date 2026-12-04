"use client";

import { useTransition } from "react";
import { Loader2 } from "lucide-react";
import { switchTenantAction } from "@/actions/tenant";

/**
 * „Öffnen/فتح“ in der Mandanten-Übersicht (TOF-0978).
 *
 * Wechselt über DIESELBE Server-Action wie der Umschalter in der Kopfzeile.
 * Vorher war das ein `<Link href="/t/{slug}">`: die Client-Navigation auf den
 * Route-Handler setzte zwar das Cookie, lud aber weder das (app)-Layout neu
 * noch leerte sie den Router-Cache. Folge: Kopfzeile zeigte weiter den alten
 * Mandanten, und Seiten, die kurz zuvor im alten Mandanten 404 waren (z. B.
 * ein Aufgaben-Link), kamen weiter als 404 aus dem Cache.
 * Die Action macht `revalidatePath("/", "layout")` + `redirect("/")` — damit
 * ist nach dem Klick alles frisch und man landet auf der Startseite des
 * Mandanten.
 */
export function OpenTenantButton({ slug, label }: { slug: string; label: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      data-testid="tenant-open"
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        startTransition(async () => {
          await switchTenantAction(slug);
        })
      }
      className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-secondary disabled:opacity-60"
    >
      {pending && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
      {label}
    </button>
  );
}
