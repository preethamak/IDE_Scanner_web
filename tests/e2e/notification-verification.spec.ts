import { expect, test } from "@playwright/test";

// Local browser/API boundary only: every workspace/provider request is mocked.
test("email channel stays untested until an explicit test returns a receipt", async ({ page }) => {
  const id = "11111111-1111-4111-8111-111111111111";
  const team = "/api/teams/team-1";
  const createdAt = "2027-01-02T12:00:00.000Z";
  const legacy = { id: "22222222-2222-4222-8222-222222222222", kind: "email_resend", label: "Earlier email", enabled: true, minimum_severity: "MEDIUM", last_validated_at: createdAt, last_error: null, created_at: createdAt };
  let channel: Record<string, unknown> | null = null;
  let testRequests = 0;
  await page.addInitScript(() => localStorage.setItem("guardrails-consent", "denied"));
  await page.route("**/api/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/session") return json({ user: { id: "user-1", provider: "cloudflare", email: "owner@example.com" } });
    if (path === "/api/teams") return json({ teams: [{ id: "team-1", name: "Security", slug: "security", role: "owner" }] });
    if (path === `${team}/watchlist`) return json({ items: [{ extension_id: "fixture.extension", baseline_version: "1.0.0", created_at: createdAt }], health: { status: "unknown" } });
    for (const resource of ["alerts", "decisions", "members", "badges"]) if (path === `${team}/${resource}`) return json({ [resource]: [] });
    if (path === `${team}/release-events`) return json({ events: [] });
    if (path === `${team}/monitoring-preferences`) return json({});
    if (path === `${team}/notification-channels`) {
      if (request.method() === "POST") {
        expect(request.postDataJSON()).toMatchObject({ kind: "email_resend", email: "security@example.com", label: "Email alerts" });
        channel = { id, label: "Email alerts", kind: "email_resend", enabled: true, minimum_severity: "MEDIUM", last_validated_at: null, last_error: null, created_at: createdAt };
        return json(channel, 201);
      }
      return json({ configured: true, channels: channel ? [legacy, channel] : [legacy], deliveries: [], digest_deliveries: [] });
    }
    if (path === `${team}/notification-channels/${id}/test` && request.method() === "POST") {
      testRequests++;
      if (testRequests === 1) return json({}); // Never interpret a 200 alone as confirmation.
      const deliveredAt = "2027-01-02T12:01:00.000Z";
      channel = { ...channel, last_validated_at: deliveredAt };
      return json({ ok: true, provider: "Email", delivered_at: deliveredAt });
    }
    return json({}, 404);
  });
  await page.goto("/workspace");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Workspace settings" }).getByRole("button", { name: "Notifications", exact: true }).click();
  const earlier = page.locator("article").filter({ hasText: "Earlier email" });
  await expect(earlier.getByText("checked", { exact: true })).toBeVisible();
  await expect(earlier.getByText(/Earlier email checks may only have validated the address/)).toBeVisible();
  await expect(page.getByText("channels with recorded checks")).toBeVisible();
  await page.getByRole("button", { name: "Email", exact: true }).click();
  await page.getByLabel("Channel name").fill("Email alerts");
  await page.getByLabel("Recipient email").fill("security@example.com");
  await page.getByRole("button", { name: "Save email channel" }).click();
  const card = page.locator("article").filter({ hasText: "Email alerts" });
  await expect(card.getByText("untested", { exact: true })).toBeVisible();
  expect(testRequests).toBe(0);
  await card.getByRole("button", { name: "Send test" }).click();
  await expect(card.getByText("Provider acceptance could not be confirmed. Refresh channel status before retrying.")).toBeVisible();
  await expect(card.getByText("untested", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Workspace settings" }).getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(card.getByText("untested", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Send test" }).click();
  await expect(card.getByText("Test accepted by Email.")).toBeVisible();
  await expect(card.getByText("checked", { exact: true })).toBeVisible();
  expect(testRequests).toBe(2);
});
