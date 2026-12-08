// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationContactForm, NotificationDashboard } from "./notification-dashboard";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
beforeEach(() => {
  refresh.mockClear();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const parent = { id: "parent", fullName: "Родитель", vkProfileUrl: "https://vk.ru/parent_name", vkSyncError: null, vkSyncAttemptedAt: null, accountActive: true, overdueCount: 0, paymentCheckError: null, contact: null };

function openEditor() { fireEvent.click(screen.getByRole("button", { name: "Изменить ссылку" })); }

describe("saved parent VK source", () => {
  it("shows the saved link in the overview before the permanent ID is resolved", () => {
    render(<NotificationDashboard overview={{ connection: { configured: false, deliveryEnabled: false, groupId: "" }, parents: [parent], history: [] }} />);
    expect(screen.getByRole("link", { name: parent.vkProfileUrl }).getAttribute("href")).toBe("https://vk.com/parent_name");
  });

  it("edits only in the dialog and discards a cancelled draft", () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    render(<NotificationContactForm parent={parent} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("Ручная привязка")).toBeNull();
    openEditor();
    expect((screen.getByLabelText("Ссылка на профиль VK") as HTMLInputElement).value).toBe(parent.vkProfileUrl);
    fireEvent.change(screen.getByLabelText("Ссылка на профиль VK"), { target: { value: "@another_name" } });
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    openEditor();
    expect((screen.getByLabelText("Ссылка на профиль VK") as HTMLInputElement).value).toBe(parent.vkProfileUrl);
  });

  it("saves the shared source without numeric ID entry and shows its refreshed value", async () => {
    const fetch = vi.fn(async () => Response.json({ status: "SYNCED", permission: "ALLOWED", vkProfileUrl: "@another_name" })); vi.stubGlobal("fetch", fetch);
    const { rerender } = render(<NotificationContactForm parent={parent} />);
    openEditor();
    fireEvent.change(screen.getByLabelText("Ссылка на профиль VK"), { target: { value: " @another_name " } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ action: "saveSource", parentId: "parent", vkProfileUrl: "@another_name" });
    expect(refresh).toHaveBeenCalled();
    rerender(<NotificationContactForm parent={{ ...parent, vkProfileUrl: "@another_name" }} />);
    expect(screen.getByRole("link", { name: "@another_name" }).getAttribute("href")).toBe("https://vk.com/another_name");
    expect(screen.getByRole("status").textContent).toBe("Ссылка обновлена.");
  });

  it("keeps the editor and draft on a save validation error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Укажите ссылку на личный профиль VK." }, { status: 400 })));
    render(<NotificationContactForm parent={parent} />); openEditor();
    fireEvent.change(screen.getByLabelText("Ссылка на профиль VK"), { target: { value: "https://example.test/profile" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("личный профиль"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByLabelText("Ссылка на профиль VK") as HTMLInputElement).value).toBe("https://example.test/profile");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("distinguishes a saved source from an unresolved binding", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ERROR", error: "Профиль занят", vkProfileUrl: "@another_name" })));
    const { rerender } = render(<NotificationContactForm parent={parent} />); openEditor();
    fireEvent.change(screen.getByLabelText("Ссылка на профиль VK"), { target: { value: "@another_name" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status").textContent).toContain("Ссылка сохранена");
    rerender(<NotificationContactForm parent={{ ...parent, vkProfileUrl: "@another_name", vkSyncError: "Профиль занят" }} />);
    expect(screen.getByRole("alert").textContent).toBe("Профиль занят");
  });

  it("reports a concurrent source change without claiming the link was updated", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "SKIPPED", error: "Данные изменились. Проверьте актуальную ссылку и повторите сохранение." })));
    render(<NotificationContactForm parent={parent} />); openEditor();
    fireEvent.change(screen.getByLabelText("Ссылка на профиль VK"), { target: { value: "@another_name" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status").textContent).toContain("Данные изменились");
    expect(screen.queryByText("Ссылка обновлена.")).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("retains a single permission check without the old manual form", async () => {
    const fetch = vi.fn(async () => Response.json({ allowed: false })); vi.stubGlobal("fetch", fetch);
    render(<NotificationContactForm parent={parent} />);
    fireEvent.click(screen.getByRole("button", { name: "Проверить разрешение VK" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Сообщения от сообщества пока не разрешены."));
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ action: "verify", parentId: "parent" });
  });
});
