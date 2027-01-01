"use client";

import { useFormState, useFormStatus } from "react-dom";
import { loginAction, type LoginState } from "@/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/components/i18n-provider";
import { LogIn } from "lucide-react";

function SubmitButton() {
  const { pending } = useFormStatus();
  const { t } = useT();
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      <LogIn className="me-1 h-4 w-4" />
      {pending ? "…" : t("login.submit")}
    </Button>
  );
}

/**
 * Ohne Netz wirft Next.js hier, und bremst schon ein Server davor (429), kommt `undefined` zurück. Beides endete sonst auf
 * einer leeren Fehlerseite.
 */
async function login(prev: LoginState, form: FormData): Promise<LoginState> {
  try {
    return (await loginAction(prev, form)) ?? { error: "RETRY" };
  } catch (err) {
    if (String((err as { digest?: unknown })?.digest).startsWith("NEXT_")) throw err; // die Weiterleitung nach dem Anmelden
    return { error: "RETRY" };
  }
}

export function LoginForm({ returnUrl = "/" }: { returnUrl?: string }) {
  const { t } = useT();
  const [state, formAction] = useFormState<LoginState, FormData>(login, {});
  // Passwort stimmt, jetzt fehlt der Code. Benutzer und Passwort bleiben im Formular stehen und gehen noch einmal mit.
  const needsCode = state.error === "CODE" || state.error === "CODE_WRONG";

  return (
    <form action={formAction} className="space-y-4">
      {/* Deep-link target (Telegram/push) — server-side sanitized again. */}
      <input type="hidden" name="returnUrl" value={returnUrl} />
      <div className={needsCode ? "hidden" : "space-y-2"}>
        <Label htmlFor="username">{t("login.username")}</Label>
        <Input
          id="username"
          name="username"
          autoComplete="username"
          autoFocus
          required
        />
      </div>
      <div className={needsCode ? "hidden" : "space-y-2"}>
        <Label htmlFor="password">{t("login.password")}</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          placeholder="••••••••"
        />
      </div>
      {needsCode && (
        <div className="space-y-2">
          <Label htmlFor="code">{t("zwei.code")}</Label>
          <Input
            id="code"
            name="code"
            dir="ltr"
            autoComplete="one-time-code"
            autoCapitalize="none"
            autoFocus
            required
            className="text-center text-lg tracking-widest"
          />
          <p className="text-xs text-muted-foreground">{t("zwei.codeHint")}</p>
        </div>
      )}
      {state.error && state.error !== "CODE" && (
        <p className="text-sm font-medium text-destructive">
          {state.error === "DEACTIVATED"
            ? t("login.deactivated")
            : state.error === "THROTTLED"
              ? t("login.throttled")
              : state.error === "RETRY"
                ? t("login.retry")
                : state.error === "CODE_WRONG"
                  ? t("zwei.falsch")
                  : t("login.error")}
        </p>
      )}
      <SubmitButton />
    </form>
  );
}
