import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Check, ShieldCheck, X } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import { brandName } from "@/lib/brand";
import { dirForLocale } from "@/lib/enums";
import { getDictionary } from "@/lib/i18n";
import { instanceUrl } from "@/lib/instance-url";
import { getActiveLocale } from "@/lib/locale";
import { ANBIETER } from "@/lib/ki/anbieter";
import { anfrageAus, SEITE_WEG, zurueckZurKi } from "@/lib/ki/oauth";
import { zweiFaktorPflicht } from "@/lib/zwei-faktor";
import { I18nProvider } from "@/components/i18n-provider";
import { Logo } from "@/components/logo";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { VerbindenForm } from "./verbinden-form";

// Hierher schickt eine KI den Menschen, damit er zustimmt (docs/KI-VERBINDEN.md). Ohne Anmeldung geht es zuerst dorthin.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function VerbindenPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  // Steht etwas doppelt da, hat jemand daran gedreht: Dann zählt es nicht.
  const frage = new URLSearchParams(Object.entries(searchParams).filter((e): e is [string, string] => typeof e[1] === "string"));
  const user = await getCurrentUser();
  if (!user) redirect(`/login?returnUrl=${encodeURIComponent(`${SEITE_WEG}?${frage}`)}`);
  if (zweiFaktorPflicht() && !user.zweiFaktor) redirect("/zwei-faktor");

  const hier = instanceUrl();
  const anfrage = anfrageAus(frage, hier);
  if (typeof anfrage === "object" && "zurueck" in anfrage) redirect(anfrage.zurueck);
  const locale = getActiveLocale();
  const t = getDictionary(locale);
  const name = anfrage === "fremd" ? "" : ANBIETER[anfrage.anbieter].name;
  const mit = (text: string) => text.replaceAll("{name}", name);

  return (
    <I18nProvider locale={locale} appName={brandName()}>
      <main
        lang={locale}
        dir={dirForLocale(locale)}
        className={`flex min-h-screen items-center justify-center bg-gradient-to-br from-indigo-50 via-white to-pink-50 p-4 dark:from-background dark:via-background dark:to-background ${locale === "ar" ? "font-cairo" : "font-sans"}`}
      >
        <Card className="w-full max-w-md overflow-hidden shadow-xl">
          <div className="brand-gradient h-1.5 w-full" />
          <CardHeader className="items-center text-center">
            <Logo size={56} />
            <CardTitle className="pt-2 text-2xl">{anfrage === "fremd" ? t["ki.nav"] : mit(t["ki.title"])}</CardTitle>
            <CardDescription className="text-base">{anfrage === "fremd" ? t["ki.foreign"] : mit(t["ki.ask"])}</CardDescription>
          </CardHeader>
          {anfrage !== "fremd" && (
            <CardContent className="space-y-5 text-sm">
              <p className="rounded-md bg-muted px-3 py-2">
                {t["ki.account"]}: <strong>{user.name}</strong> <bdi dir="ltr">@{user.username}</bdi>
              </p>
              <div>
                <h2 className="mb-2 font-semibold">{mit(t["ki.can"])}</h2>
                <ul className="space-y-2">
                  {([["ki.canRead", Check], ["ki.canWrite", Check], ["ki.cannot", X], ["ki.yourName", ShieldCheck]] as const).map(([k, Icon]) => (
                    <li key={k} className="flex gap-2">
                      <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span>{t[k]}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <VerbindenForm anfrage={frage.toString()} nein={zurueckZurKi(anfrage, hier, { error: "access_denied" })} warnung={mit(t["ki.self"])} />
            </CardContent>
          )}
        </Card>
      </main>
    </I18nProvider>
  );
}
