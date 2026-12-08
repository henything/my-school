// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotificationDashboard } from "./notification-dashboard";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

describe("notification log", () => {
  it("removes the remind action after refresh shows payment or an unverifiable payment", () => {
    const parent = { id: "parent", fullName: "Анна", vkProfileUrl: null, vkSyncError: null, vkSyncAttemptedAt: null, accountActive: true, overdueCount: 1, paymentCheckError: null, contact: null };
    const overview: ComponentProps<typeof NotificationDashboard>["overview"] = { connection: { configured: false, deliveryEnabled: false, groupId: "" }, parents: [parent], history: [] };
    const { rerender } = render(<NotificationDashboard overview={overview} />);
    expect(screen.getByRole("button", { name: /Напомнить/ })).toBeTruthy();
    rerender(<NotificationDashboard overview={{ ...overview, parents: [{ ...parent, overdueCount: 0 }] }} />);
    expect(screen.queryByRole("button", { name: /Напомнить/ })).toBeNull();
    rerender(<NotificationDashboard overview={{ ...overview, parents: [{ ...parent, paymentCheckError: "Проверка оплаты недоступна" }] }} />);
    expect(screen.queryByRole("button", { name: /Напомнить/ })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("Проверка оплаты недоступна");
  });
  it("shows reasons, send times and invoice numbers and filters by result and invoice", () => {
    const common = { paymentUrl: "https://example.test/parent/payments", automatic: true, attempts: 0, message: "", createdAt: "2026-12-06T08:00:00Z", nextAttemptAt: "2026-12-06T08:00:00Z" };
    const overview: ComponentProps<typeof NotificationDashboard>["overview"] = {
      connection: { configured: true, deliveryEnabled: false, groupId: "1" }, parents: [],
      history: [
        { ...common, id: "blocked", parentId: "p1", parentName: "Анна", invoiceNumbers: ["INV-1"], status: "SKIPPED", error: "Не задан профиль VK родителя.", sentAt: null },
        { ...common, id: "sent", parentId: "p2", parentName: "Олег", invoiceNumbers: ["INV-2"], automatic: false, status: "SENT", error: null, attempts: 1, sentAt: "2026-12-06T08:05:00Z", message: "Напоминание" },
        { ...common, id: "denied", parentId: "p3", parentName: "Ирина", invoiceNumbers: ["INV-3"], status: "FAILED", error: "ДЕМО: VK недоступен для этого родителя (901).", sentAt: null }
      ]
    };
    render(<NotificationDashboard overview={overview} showParents={false} />);
    const table = screen.getByRole("table", { name: "Журнал уведомлений" });
    expect(within(table).getByText("Не задан профиль VK родителя.")).toBeTruthy();
    expect(within(table).getByText("INV-2")).toBeTruthy();
    expect(within(table).getAllByRole("columnheader").map(h => h.textContent)).toEqual(["Отправлено", "Родитель и счета", "Канал", "Кем отправлено", "Статус", "Попытки", "Причина"]);
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    const sentRow = within(table).getByText("Олег").closest("tr")!;
    expect(sentRow.cells[0].textContent).not.toBe("—");
    expect(sentRow.cells[3].textContent).toBe("Админом");
    expect(sentRow.cells[4].textContent).toBe("Отправлено");
    expect(sentRow.cells[6].textContent).toBe("—");
    expect(sentRow.className).toBe("");
    const blockedRow = within(table).getByText("Анна").closest("tr")!;
    expect(blockedRow.cells[0].textContent).toBe("—");
    expect(blockedRow.cells[3].textContent).toBe("Системой");
    expect(blockedRow.className).toContain("red-soft");
    expect(within(table).getByText(/Проверьте, что ссылка ведёт на нужного родителя/)).toBeTruthy();
    expect(table.querySelector("details")).toBeNull();
    fireEvent.change(screen.getByLabelText("Статус отправки"), { target: { value: "SKIPPED" } });
    expect(within(table).queryByText("Олег")).toBeNull();
    expect(within(table).getByText("Анна")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Поиск в журнале"), { target: { value: "INV-2" } });
    expect(screen.getByText("Уведомления по фильтрам не найдены.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Статус отправки"), { target: { value: "ALL" } });
    expect(within(table).getByText("Олег")).toBeTruthy();
    expect(within(table).queryByText("Анна")).toBeNull();
  });
});
