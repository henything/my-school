// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotificationContactForm, NotificationDashboard } from "./notification-dashboard";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const parent = { id: "parent", fullName: "Родитель", vkProfileUrl: "https://vk.ru/parent_name", vkSyncError: null, vkSyncAttemptedAt: null, accountActive: true, overdueCount: 0, contact: null };

describe("saved parent VK source", () => {
  it("shows the saved profile link in the overview even before its permanent ID is resolved", () => {
    render(<NotificationDashboard overview={{ connection: { configured: false, deliveryEnabled: false, groupId: "" }, parents: [parent], history: [] }} />);
    expect(screen.getByRole("link", { name: parent.vkProfileUrl }).getAttribute("href")).toBe("https://vk.com/parent_name");
    expect(screen.getByText("Ссылка сохранена, привязка будет проверена автоматически.")).toBeTruthy();
  });
  it("uses the existing link without requiring reentry of a numeric ID", async () => {
    const fetch = vi.fn(async () => Response.json({ status: "SYNCED", permission: "ALLOWED" })); vi.stubGlobal("fetch", fetch);
    render(<NotificationContactForm parent={parent} />);
    expect((screen.getByLabelText("Ссылка VK из карточки родителя") as HTMLInputElement).value).toBe(parent.vkProfileUrl);
    fireEvent.click(screen.getByRole("button", { name: "Синхронизировать сохранённую ссылку" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Профиль синхронизирован"));
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ action: "sync", parentId: "parent" });
  });
  it("saves the same source field and displays a duplicate/profile error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ERROR", error: "Этот профиль уже связан с другим родителем" })));
    render(<NotificationContactForm parent={parent} />);
    fireEvent.change(screen.getByLabelText("Ссылка VK из карточки родителя"), { target: { value: "@another_name" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить ссылку и синхронизировать" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("другим родителем"));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
