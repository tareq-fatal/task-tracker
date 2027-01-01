"use client";

import { useState } from "react";
import { useFormState, useFormStatus } from "react-dom";
import { zweiFaktorAnAction, zweiFaktorAusAction, type ZweiFaktorStand } from "@/actions/zwei-faktor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopyAddress } from "@/components/copy-address";
import { useT } from "@/components/i18n-provider";

type Neu = { geheimnis: string; link: string; qr: string };

function Knoepfe({ an, pflicht, aus }: { an: boolean; pflicht: boolean; aus: (form: FormData) => void }) {
  const { t } = useT();
  const { pending } = useFormStatus();
  return (
    <div className="space-y-2">
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "…" : t(an ? "zwei.neueCodes" : "zwei.an")}
      </Button>
      {an && (
        <Button type="submit" formAction={aus} variant="outline" size="lg" className="w-full" disabled={pending}>
          {t(pflicht ? "zwei.neu" : "zwei.aus")}
        </Button>
      )}
      {(an || !pflicht) && (
        <Button asChild variant="ghost" size="lg" className="w-full">
          <a href="/settings">{t("settings.title")}</a>
        </Button>
      )}
    </div>
  );
}

/** Einrichten (neu), verwalten (an), und danach einmal die Ersatz-Codes zeigen. */
export function ZweiFaktorForm({ pflicht, username, neu, an }: { pflicht: boolean; username: string; neu: Neu | null; an: string }) {
  const { t } = useT();
  const [stand, anschalten] = useFormState<ZweiFaktorStand, FormData>(zweiFaktorAnAction, {});
  const [ausStand, ausschalten] = useFormState<ZweiFaktorStand, FormData>(zweiFaktorAusAction, {});
  const [kopiert, setKopiert] = useState(false);

  if (stand.codes) {
    return (
      <div className="space-y-4 text-sm" data-testid="ersatz-codes">
        <h2 className="text-base font-semibold">{t("zwei.codesTitel")}</h2>
        <p>{t("zwei.codesHint")}</p>
        <ul dir="ltr" className="grid grid-cols-1 gap-1.5 rounded-md bg-muted p-3 text-center font-mono sm:grid-cols-2">
          {stand.codes.map((code) => (
            <li key={code} className="select-all">{code}</li>
          ))}
        </ul>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          onClick={() => void navigator.clipboard?.writeText(stand.codes!.join("\n")).then(() => setKopiert(true), () => {})}
        >
          {t(kopiert ? "invite.copied" : "invite.copy")}
        </Button>
        <Button asChild size="lg" className="w-full">
          <a href="/">{t("zwei.weiter")}</a>
        </Button>
      </div>
    );
  }

  const fehler = stand.fehler ?? ausStand.fehler;
  return (
    <form action={anschalten} className="space-y-4 text-sm">
      {neu ? (
        <>
          <p>{t("zwei.schritt1")}</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={neu.qr} alt="" width={208} height={208} className="mx-auto rounded-md border" />
          <Button asChild variant="outline" size="lg" className="w-full">
            <a href={neu.link}>{t("zwei.oeffnen")}</a>
          </Button>
          <div>
            <p>{t("zwei.hand")}</p>
            <CopyAddress value={neu.geheimnis} />
          </div>
          <p>{t("zwei.schritt2")}</p>
        </>
      ) : (
        <p className="rounded-md bg-muted px-3 py-2">{an}</p>
      )}
      <input type="text" name="username" value={username} readOnly autoComplete="username" className="hidden" />
      <div className="space-y-2">
        <Label htmlFor="password">{t("login.password")}</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="code">{t("zwei.code")}</Label>
        <Input
          id="code"
          name="code"
          dir="ltr"
          autoComplete="one-time-code"
          autoCapitalize="none"
          inputMode={neu ? "numeric" : undefined}
          required
          className="text-center text-lg tracking-widest"
        />
        {!neu && <p className="text-xs text-muted-foreground">{t("zwei.codeHint")}</p>}
      </div>
      {fehler && (
        <p role="alert" className="font-medium text-red-700 dark:text-red-400">
          {t(fehler === "CODE" ? "zwei.falsch" : fehler === "PASSWORT" ? "zwei.passwortFalsch" : "zwei.gebremst")}
        </p>
      )}
      <Knoepfe an={!neu} pflicht={pflicht} aus={ausschalten} />
    </form>
  );
}
