"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { createSession, destroySession, verifyPasswordOf } from "@/lib/auth";
import { clientIp, createLoginThrottle } from "@/lib/login-throttle";
import { setLocaleCookie } from "@/lib/locale";
import { setTenantCookie } from "@/lib/tenant";
import { isLocale, isSuperAdmin } from "@/lib/enums";
import { loginSchema } from "@/lib/validation";
import { safeReturnUrl } from "@/lib/return-url";
import { codeStimmt, mitBremse } from "@/lib/zwei-faktor";

export type LoginState = { error?: string };

const throttle = createLoginThrottle();

export async function loginAction(
  _prev: LoginState,
  formData: FormData
): Promise<LoginState> {
  const parsed = loginSchema.safeParse({
    username: formData.get("username"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    return { error: "INVALID" };
  }

  const username = parsed.data.username.toLowerCase();
  const ip = clientIp(headers());
  if (throttle.blocked(username, ip)) return { error: "THROTTLED" };

  const user = await prisma.user.findUnique({
    where: { username },
  });

  if (!(await verifyPasswordOf(user, parsed.data.password)) || !user) {
    throttle.fail(username, ip);
    return { error: "INVALID" };
  }

  // Temporarily deactivated accounts (SubAdmin feature): friendly block.
  if (user.deactivatedAt) {
    return { error: "DEACTIVATED" };
  }

  // Zweiter Faktor (docs/ZWEI-FAKTOR.md): Das Formular schickt danach alles noch einmal, mit Code.
  if (user.totpSeit) {
    const code = String(formData.get("code") ?? "").trim();
    if (!code) return { error: "CODE" };
    const fehler = await mitBremse(user.id, async () => ((await codeStimmt(user, code)) ? null : "CODE_WRONG"));
    if (fehler) return { error: fehler === "GEBREMST" ? "THROTTLED" : fehler };
  }
  throttle.clear(username, ip);

  await createSession(user.id);
  if (isLocale(user.locale)) setLocaleCookie(user.locale);
  // Remember the tenant on this device so the login page can show its logo
  // next time (Bug 5). NOT for SuperAdmins — for them the cookie is the
  // tenant-switcher selection and must survive re-logins.
  if (!isSuperAdmin(user.role)) {
    const tenant = await prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { slug: true },
    });
    if (tenant) setTenantCookie(tenant.slug);
  }
  // Deep-link flow (Telegram/push): land on the notified task, not "/".
  redirect(safeReturnUrl(formData.get("returnUrl") as string | null));
}

export async function logoutAction(): Promise<void> {
  await destroySession();
  redirect("/login");
}

/**
 * "Sign in with a different account" on the no-access page — the fix for the
 * Telegram-WebView identity mismatch (its cookie jar can hold a STALE session
 * of another user, e.g. the IT account used during device setup, while the
 * notification correctly targeted the real assignee). Ends the wrong session
 * and returns to login with the task as returnUrl.
 */
export async function switchAccountAction(returnUrl: string): Promise<void> {
  await destroySession();
  redirect(`/login?returnUrl=${encodeURIComponent(safeReturnUrl(returnUrl))}`);
}
