"use client";

import { useEffect } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { erlaubeKiAction, type KiStand } from "@/actions/ki";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";

function Verbinden({ fertig }: { fertig: boolean }) {
  const { t } = useT();
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" className="w-full" disabled={pending || fertig}>
      {pending || fertig ? "…" : t("ki.yes")}
    </Button>
  );
}

/** Ja oder Nein. Zurück zur KI geht es mit einem gewöhnlichen Seitenwechsel, die Adresse hat der Server geprüft. */
export function VerbindenForm({ anfrage, nein, warnung }: { anfrage: string; nein: string; warnung: string }) {
  const { t } = useT();
  const [stand, aktion] = useFormState<KiStand, FormData>(erlaubeKiAction, {});
  useEffect(() => {
    if (stand.ziel) window.location.assign(stand.ziel);
  }, [stand.ziel]);

  return (
    <form action={aktion} className="space-y-4">
      <input type="hidden" name="anfrage" value={anfrage} />
      <fieldset className="space-y-2">
        <legend className="mb-2 font-semibold">{t("ki.scope")}</legend>
        {(["read,write", "read"] as const).map((umfang, i) => (
          <label key={umfang} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
            <input type="radio" name="umfang" value={umfang} defaultChecked={i === 0} className="h-4 w-4 accent-primary" />
            {t(umfang === "read" ? "ki.scopeRead" : "ki.scopeAll")}
          </label>
        ))}
      </fieldset>
      <p className="text-muted-foreground">{warnung}</p>
      {stand.fehler && <p role="alert" className="font-medium text-red-700 dark:text-red-400">{stand.fehler}</p>}
      <div className="space-y-2">
        <Verbinden fertig={Boolean(stand.ziel)} />
        <Button asChild variant="ghost" size="lg" className="w-full">
          <a href={nein}>{t("ki.no")}</a>
        </Button>
      </div>
    </form>
  );
}
