import { expect, test, type Page } from "@playwright/test";

const endpoint = "**/api/design-partners";
const name = "Test partner";
const workEmail = "partner@example.test";
const company = "Test team";

async function fillForm(page: Page) {
  await page.goto("/design-partners");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Work email").fill(workEmail);
  await page.getByLabel("Company or project").fill(company);
  return page.getByRole("button", { name: "Request design partnership" });
}

test("submits the design partner form and shows the receipt", async ({ page }) => {
  await page.route(endpoint, async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toMatchObject({
      name, work_email: workEmail, company,
    });
    await route.fulfill({ status: 201, json: { ok: true } });
  });

  await (await fillForm(page)).click();

  await expect(page.getByRole("heading", { name: "Request received." })).toBeVisible();
});

test("announces a service error and retains the draft", async ({ page }) => {
  await page.route(endpoint, (route) => route.fulfill({
    status: 503,
    json: { error: "We could not record your request just now. Email hello@abscissa.dev and we will follow up directly." },
  }));

  const submit = await fillForm(page);
  await submit.click();

  await expect(page.getByRole("alert").filter({ hasText: "We could not record your request just now" })).toBeVisible();
  await expect(page.getByLabel("Work email")).toHaveValue(workEmail);
  await expect(submit).toBeEnabled();
});

test("can retry after a transport failure without re-entering fields", async ({ page }) => {
  let calls = 0;
  await page.route(endpoint, async (route) => {
    calls += 1;
    if (calls === 1) await route.abort("failed");
    else await route.fulfill({ status: 201, json: { ok: true } });
  });

  const submit = await fillForm(page);
  await submit.click();
  await expect(page.getByRole("alert").filter({ hasText: "Try again or email hello@abscissa.dev" })).toBeVisible();
  await expect(page.getByLabel("Work email")).toHaveValue(workEmail);
  await expect(submit).toBeEnabled();

  await submit.click();
  await expect(page.getByRole("heading", { name: "Request received." })).toBeVisible();
  expect(calls).toBe(2);
});

test("recovers from a non-JSON gateway response", async ({ page }) => {
  await page.route(endpoint, (route) => route.fulfill({
    status: 502, contentType: "text/html", body: "<p>Bad gateway</p>",
  }));

  const submit = await fillForm(page);
  await submit.click();

  await expect(page.getByRole("alert").filter({ hasText: "Try again or email hello@abscissa.dev" })).toBeVisible();
  await expect(submit).toBeEnabled();
});
