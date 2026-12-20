import { expect, test } from "@playwright/test";

// Use a disposable local school with at least one child assigned to a group.
// Include long child/parent/group names to exercise wrapping.
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const login = process.env.QA_ADMIN_LOGIN;
const password = process.env.QA_ADMIN_PASSWORD;
const filter = process.env.QA_CHILD_FILTER;

test.skip(!login || !password, "Set QA_ADMIN_LOGIN and QA_ADMIN_PASSWORD for a local QA school.");

test.beforeEach(async ({ page }) => {
  const response = await page.request.post(`${baseURL}/api/auth/login`, { data: { login, password } });
  expect(response.ok()).toBe(true);
  await page.goto(`${baseURL}/admin/directories`);
  if (filter) {
    await expect(async () => {
      const search = page.getByRole("textbox", { name: "Поиск", exact: true });
      await search.fill("");
      await search.fill(filter);
      await expect(page.getByRole("table", { name: "Дети", exact: true }).locator("tbody tr").first()).toContainText(filter);
    }).toPass({ timeout: 15_000 });
  }
});

test("child attendance and actions fit from phone to wide desktop without horizontal scrolling", async ({ page }) => {
  test.setTimeout(60_000);
  const table = page.getByRole("table", { name: "Дети", exact: true });
  await expect(table.getByRole("combobox", { name: "Дни посещения", exact: true }).first()).toBeVisible();
  for (const width of [280, 320, 360, 375, 390, 430, 640, 768, 820, 1023, 1024, 1280, 1440, 1920, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    const issues = await table.evaluate((element) => {
      const problems: string[] = [];
      if (element.scrollWidth > element.clientWidth + 1) problems.push("child table scrolls horizontally");
      if (document.documentElement.scrollWidth > innerWidth + 1) problems.push("page scrolls horizontally");
      for (const cell of element.querySelectorAll("tbody td")) {
        const bounds = cell.getBoundingClientRect();
        for (const control of cell.querySelectorAll<HTMLElement>("input,select,button")) {
          const box = control.getBoundingClientRect();
          if (!box.width || !box.height) continue;
          if (box.left < bounds.left - 1 || box.right > bounds.right + 1) problems.push(`control outside cell: ${control.getAttribute("aria-label") ?? control.textContent}`);
          if (control.tagName === "BUTTON" && (control.scrollWidth > control.clientWidth + 1 || control.scrollHeight > control.clientHeight + 1)) problems.push(`clipped button: ${control.textContent}`);
        }
      }
      return problems;
    });
    expect(issues, `Layout at ${width}px`).toEqual([]);
    const actions = table.getByRole("button", { name: /^(Перевести|Завершить занятия с перерасчётом)$/ });
    for (const button of await actions.all()) {
      const box = await button.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    }
  }
});

test("attendance can be saved with the keyboard on a small screen with enlarged text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  const table = page.getByRole("table", { name: "Дети", exact: true });
  const form = table.locator("form").filter({ has: page.getByRole("combobox", { name: "Дни посещения", exact: true }) }).first();
  await form.getByRole("combobox", { name: "Дни посещения", exact: true }).selectOption("2");
  await form.getByLabel("Применять с даты", { exact: true }).fill("2027-01-05");
  let submitted: unknown;
  await page.route("**/api/children/*/attendance-plan", async route => {
    expect(route.request().method()).toBe("POST");
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  const button = form.getByRole("button", { name: "Сохранить", exact: true });
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport({ ratio: 1 });
  await button.focus();
  await button.press("Enter");
  await expect(form.getByRole("status")).toHaveText("Сохранено");
  expect(submitted).toEqual({ weekday: 2, effectiveFrom: "2027-01-05" });
  await expect.poll(() => table.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
});

test("transfer and settlement dialogs fit long child names on small screens", async ({ page }) => {
  const table = page.getByRole("table", { name: "Дети", exact: true });
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await table.getByRole("button", { name: "Завершить занятия с перерасчётом", exact: true }).last().click();
    const settlement = page.getByRole("dialog", { name: "Завершить занятия с перерасчётом", exact: true });
    await expect(settlement).toBeVisible();
    await expect.poll(() => settlement.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await settlement.getByRole("button", { name: "Закрыть", exact: true }).click();
    await table.getByRole("button", { name: "Перевести", exact: true }).last().click();
    const transfer = page.getByRole("dialog", { name: "Перевести ребёнка", exact: true });
    await expect(transfer).toBeVisible();
    expect(await transfer.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await transfer.getByRole("button", { name: "Отмена", exact: true }).click();
  }
});
