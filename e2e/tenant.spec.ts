import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test("tenant isolation: a tenant user only sees their tenant's data", async ({
  page,
}) => {
  await login(page, "tarek", "Demo-2026!", "de");

  // Sees own-tenant task...
  await expect(
    page.getByText("Website-Domain verlängern")
  ).toBeVisible();

  // ...and on the admin task list, only the 3 tarek-tenant tasks (von 3)
  await page.goto("/admin/tasks");
  await expect(page.getByText("Steuerunterlagen 2025 sortieren")).toBeVisible();
  await expect(page.getByText(/von 3\)/)).toBeVisible();

  // ...never the Objektus or Marine data
  await expect(page.getByText("Radar-Kalibrierung Pier 3")).toHaveCount(0);
  await expect(page.getByText("إعادة تصميم الصفحة الرئيسية")).toHaveCount(0);
});

test("a tenant user cannot switch tenants via /t/{slug}", async ({ page }) => {
  await login(page, "tarek", "Demo-2026!", "de");
  await page.goto("/t/marine"); // attempt to jump to another tenant
  await expect(page).toHaveURL("/"); // redirected home, still tarek
  await page.goto("/admin/tasks");
  await expect(page.getByText("Steuerunterlagen 2025 sortieren")).toBeVisible();
  await expect(page.getByText("Radar-Kalibrierung Pier 3")).toHaveCount(0);
});

test("super-admin can switch tenants and sees that tenant's data", async ({
  page,
}) => {
  await login(page, "admin", "Admin-2026!", "de");

  // switch to Marine
  await page.goto("/t/marine");
  await expect(page).toHaveURL("/");
  await page.goto("/admin/tasks");
  await expect(page.getByText("Radar-Kalibrierung Pier 3")).toBeVisible();
  await expect(page.getByText("Steuerunterlagen 2025 sortieren")).toHaveCount(0);

  // switch back to Objektus (search to avoid the 200-row table cap)
  await page.goto("/t/objektus");
  await page.goto(`/admin/tasks?q=${encodeURIComponent("إعادة تصميم")}`);
  await expect(page.getByText("إعادة تصميم الصفحة الرئيسية")).toBeVisible();
  // Marine data never leaks into Objektus, even when searching for it
  await page.goto("/admin/tasks?q=Radar-Kalibrierung");
  await expect(page.getByText("Radar-Kalibrierung Pier 3")).toHaveCount(0);
});

// TOF-0978: „Öffnen“ in der Mandanten-Übersicht war ein <Link> auf /t/{slug}.
// Die Client-Navigation setzte das Cookie, ließ aber Kopfzeile und Router-Cache
// auf dem alten Mandanten stehen — ein kurz zuvor (zu Recht) mit 404
// beantworteter Aufgaben-Link blieb danach 404.
test("Mandanten-Übersicht: Öffnen wechselt vollständig (Kopfzeile + Cache)", async ({
  page,
}) => {
  await login(page, "admin", "Admin-2026!", "de");

  // Aufgabe im Mandanten Marine merken
  await page.goto("/t/marine");
  await page.goto("/admin/tasks?q=Radar-Kalibrierung");
  const href = await page
    .getByRole("link", { name: "Radar-Kalibrierung Pier 3" })
    .first()
    .getAttribute("href");
  expect(href).toMatch(/^\/tasks\//);

  // Ausgangslage: Objektus aktiv; der Marine-Link ist dort 404 (so gewollt)
  await page.goto("/t/objektus");
  await page.goto(href!);
  await expect(page.getByText("This page could not be found")).toBeVisible();

  // Über die App (Client-Navigation) zur Übersicht und Marine öffnen
  await page.locator('a[href="/admin/mandanten"]').first().click();
  await page.waitForURL("**/admin/mandanten");
  await page
    .getByTestId("tenant-row")
    .filter({ hasText: "/marine" })
    .getByTestId("tenant-open")
    .click();

  // Gültige Seite (Startseite), Kopfzeile zeigt den neuen Mandanten
  await expect(page).toHaveURL("/");
  await expect(page.getByText("This page could not be found")).toHaveCount(0);
  await expect(
    page.getByTitle("Mandant wechseln").filter({ hasText: "Marine (Coast Shield)" }).first()
  ).toBeVisible();

  // Dieselbe Aufgabe per Client-Navigation: jetzt erreichbar, kein 404 aus dem Cache
  await page.evaluate((h) => (window as any).next.router.push(h), href!);
  await expect(page.getByRole("heading", { name: "Radar-Kalibrierung Pier 3" })).toBeVisible();
});
