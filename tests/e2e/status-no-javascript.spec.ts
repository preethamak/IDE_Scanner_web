import { expect, test } from "@playwright/test";

test("mobile landing status link exposes the complete health result without JavaScript", async ({ browser }) => {
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  try {
    await page.goto("/");
    const link = page.getByRole("region", { name: "Registry statistics" })
      .getByRole("link", { name: /Scan service status/ });
    await link.click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(page.getByRole("heading", { name: "GuardRails service status" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Current state", { exact: true })).toBeVisible();
    for (const name of ["Extension registry", "Deep Scan", "Scan execution", "Notification delivery", "Public API and data store"]) {
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    }
    await expect(page.getByText("No incidents returned by this check.", { exact: true })).toBeVisible();
    await expect(page.getByText(/An empty result does not verify incident-log availability/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Open status JSON" })).toHaveAttribute("href", "/api/status");
    await expect(page.getByRole("heading", { name: "Checking service health…" })).toHaveCount(0);
  } finally {
    await page.close();
  }
});
