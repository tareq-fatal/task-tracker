import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { format } from "date-fns";
import QRCode from "qrcode";
import { getCurrentUser } from "@/lib/auth";
import { brandName } from "@/lib/brand";
import { dirForLocale } from "@/lib/enums";
import { getDictionary } from "@/lib/i18n";
import { getActiveLocale } from "@/lib/locale";
import { prisma } from "@/lib/prisma";
import { otpauth } from "@/lib/totp";
import { einrichten, zweiFaktorPflicht } from "@/lib/zwei-faktor";
import { I18nProvider } from "@/components/i18n-provider";
import { Logo } from "@/components/logo";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ZweiFaktorForm } from "./zwei-faktor-form";

// Zweiter Faktor einrichten und verwalten (docs/ZWEI-FAKTOR.md). Außerhalb der App, denn wo er Pflicht ist, kommt man ohne
// ihn nicht hinein.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ZweiFaktorPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?returnUrl=/zwei-faktor");
  const locale = getActiveLocale();
  const t = getDictionary(locale);
  const pflicht = zweiFaktorPflicht();

  const geheimnis = await einrichten(user.id);
  const link = geheimnis && otpauth(geheimnis, user.username, t["app.name"]);
  const an = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpSeit: true, ersatzCodes: true } });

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
            <CardTitle className="pt-2 text-2xl">{t["zwei.titel"]}</CardTitle>
            <CardDescription className="text-base">
              {t["zwei.warum"]} {pflicht && t["zwei.pflicht"]}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ZweiFaktorForm
              pflicht={pflicht}
              username={user.username}
              neu={geheimnis && link ? { geheimnis, link, qr: await QRCode.toDataURL(link, { margin: 1, width: 208 }) } : null}
              an={an.totpSeit ? `${t["zwei.seit"]} ${format(an.totpSeit, "dd.MM.yyyy")}. ${t["zwei.uebrig"]} ${an.ersatzCodes.length}` : ""}
            />
          </CardContent>
        </Card>
      </main>
    </I18nProvider>
  );
}
