import { requireUser } from "@/lib/auth";
import { getDictionary } from "@/lib/i18n";
import { instanceUrl } from "@/lib/instance-url";
import { getActiveLocale } from "@/lib/locale";
import { trenneKiAction } from "@/actions/ki";
import { ANBIETER, istAnbieter } from "@/lib/ki/anbieter";
import { verbindungen } from "@/lib/ki/dienst";
import { MCP_WEG } from "@/lib/ki/oauth";
import { CopyAddress } from "@/components/copy-address";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

// Claude oder ChatGPT mit dem eigenen Konto verbinden und wieder trennen (docs/KI-VERBINDEN.md). Für alle, nicht nur Admins:
// Eine Verbindung kann nie mehr als der Mensch, dem sie gehört.
export const dynamic = "force-dynamic";

export default async function VerbindungenPage() {
  const user = await requireUser();
  const locale = getActiveLocale();
  const t = getDictionary(locale);
  const offen = await verbindungen(user.id, user.tenantId);
  const wann = (d: Date | null) => (d ? d.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : "–");

  return (
    <div className="container max-w-2xl space-y-6 py-6">
      <div>
        <h1 className="text-2xl font-bold">{t["ki.nav"]}</h1>
        <p className="text-sm text-muted-foreground">{t["ki.pageHint"]}</p>
      </div>
      <Card>
        <CardContent className="p-5">
          <ol className="list-decimal space-y-4 ps-5 text-sm">
            <li>
              {t["ki.step1"]}
              <CopyAddress value={instanceUrl() + MCP_WEG} />
            </li>
            <li>
              {t["ki.step2"]}
              <div className="mt-2">
                <Button asChild variant="outline" size="sm">
                  <a href="https://claude.ai/plugins" target="_blank" rel="noreferrer">{t["ki.open"]}</a>
                </Button>
              </div>
            </li>
            <li>{t["ki.step3"]}</li>
          </ol>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-5">
          <h2 className="mb-3 font-semibold">{t["ki.list"]}</h2>
          {offen.length === 0 && <p className="text-sm text-muted-foreground">{t["ki.none"]}</p>}
          <ul className="divide-y text-sm" data-testid="ki-verbindungen">
            {offen.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <span className="font-medium">{istAnbieter(v.anbieter) ? ANBIETER[v.anbieter].name : v.anbieter}</span>
                  <span className="text-muted-foreground"> · {t[v.scopes === "read" ? "ki.scopeRead" : "ki.scopeAll"]}</span>
                  <span className="block text-xs text-muted-foreground">{t["ki.lastUsed"]} {wann(v.zuletzt)}</span>
                </div>
                <form action={trenneKiAction}>
                  <input type="hidden" name="id" value={v.id} />
                  <Button type="submit" variant="outline" size="sm">{t["ki.disconnect"]}</Button>
                </form>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
