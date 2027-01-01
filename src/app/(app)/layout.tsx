import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { getActiveTenant, listTenants } from "@/lib/tenant";
import { getActiveLocale } from "@/lib/locale";
import { isSuperAdmin, isAdminRole } from "@/lib/enums";
import { I18nProvider } from "@/components/i18n-provider";
import { ToastProvider } from "@/components/toast";
import { NoticeToast } from "@/components/notice-toast";
import { RevealBanner } from "@/components/reveal-hidden-toggle";
import { getRevealState } from "@/actions/hidden-projects";
import { AppShell } from "@/components/app-shell";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { UpdatePrompt } from "@/components/update-prompt";
import { PushBootstrap } from "@/components/push-bootstrap";
import { SentryUserContext } from "@/components/sentry-user-context";
import { resolveBranding, brandStyle } from "@/lib/branding";
import { brandName } from "@/lib/brand";
import { DisplayLevelBanner } from "@/components/display-level";
import { getTenantDisplayLevel } from "@/lib/project-visibility/service";
import { zweiFaktorPflicht } from "@/lib/zwei-faktor";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getActiveTenant();
  if (!ctx) redirect("/login");
  const { user, tenant } = ctx;
  if (zweiFaktorPflicht() && !user.zweiFaktor) redirect("/zwei-faktor");

  Sentry.setUser({ id: user.id, username: user.username });
  Sentry.setTag("tenantId", user.tenantId);
  Sentry.setTag("tenantSlug", user.tenantSlug);
  Sentry.setTag("role", user.role);

  const locale = getActiveLocale();
  const tenants = isSuperAdmin(user.role) ? await listTenants() : [];
  const branding = resolveBranding(tenant);
  const reveal = await getRevealState(); // TOF-0966
  const displayLevel = isAdminRole(user.role) ? await getTenantDisplayLevel(tenant.id) : []; // TOF-0967

  return (
    // TOF-0795: Instanz-Name zur Laufzeit (APP_NAME) an die Client-Komponenten.
    <I18nProvider locale={locale} appName={brandName()}>
      {/* Per-tenant white-label: override the Ocean-Pro brand vars */}
      <style dangerouslySetInnerHTML={{ __html: brandStyle(branding) }} />
      <ToastProvider>
        <NoticeToast />
        {displayLevel.length > 0 && <DisplayLevelBanner level={displayLevel} />}
        {reveal.active && <RevealBanner />}
        <SentryUserContext user={user} />
        <AppShell
          user={user}
          locale={locale}
          tenant={tenant}
          tenants={tenants}
        >
          {children}
        </AppShell>
        <OnboardingFlow
          name={user.name}
          role={user.role}
          needsOnboarding={!user.onboardedAt}
          needsTour={!!user.onboardedAt && !user.hasSeenTour}
        />
        <UpdatePrompt />
        <PushBootstrap
          vapidPublicKey={process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? ""}
        />
      </ToastProvider>
    </I18nProvider>
  );
}
