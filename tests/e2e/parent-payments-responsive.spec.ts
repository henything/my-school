import { expect, test } from "@playwright/test";

// Regression: parent payment actions were outside the visible table at phone
// widths. Check actual CSS layout, including nested horizontal scrolling.
// Seed an unpaid invoice for this local QA parent before running the suite.
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const login = process.env.QA_PARENT_LOGIN;
const password = process.env.QA_PARENT_PASSWORD;

test.skip(!login || !password, "Set QA_PARENT_LOGIN and QA_PARENT_PASSWORD for a local parent with an unpaid invoice.");

test.beforeEach(async ({ page }) => {
  const response = await page.request.post(`${baseURL}/api/auth/login`, {
    data: { login, password }
  });
  expect(response.ok()).toBe(true);
});

for (const width of [280, 320, 360, 375, 390, 414, 540, 640, 768, 820, 1024, 1280, 1440, 1920, 2560]) {
  test(`payment actions fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${baseURL}/parent/payments`);
    const invoices = page.locator("section").filter({ has: page.getByRole("heading", { name: "Счета", exact: true }) });
    const buttons = invoices.getByRole("button", { name: "Оплатить через СБП" });
    await expect(buttons.first()).toBeVisible();
    for (const button of await buttons.all()) {
      // Measure before scrolling: scrollIntoView could otherwise hide this
      // regression by scrolling a wide table sideways to the button.
      const box = await button.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(await invoices.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("payment action and error fit with doubled text and keyboard activation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto(`${baseURL}/parent/payments`);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  const invoices = page.locator("section").filter({ has: page.getByRole("heading", { name: "Счета", exact: true }) });
  const button = invoices.getByRole("button", { name: "Оплатить через СБП" }).first();
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ ratio: 1 });
  await page.route("**/api/parent/invoices/*/pay", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON().expectedAmountKopeks).toBeGreaterThan(0);
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Сумма счёта изменилась. Обновите страницу и проверьте остаток перед оплатой." }) });
  });
  await button.focus();
  await button.press("Enter");
  await expect(invoices.getByRole("alert")).toBeVisible();
  expect(await invoices.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
