// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_NOTIFICATION_SETTINGS } from "@/server/notifications/settings";
import { NotificationSettingsForm } from "./settings-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("reminder settings form", () => {
  it("saves edited settings", async () => {
    const request = vi.fn(async (_url, init) => Response.json({ settings: JSON.parse(init.body) }));
    vi.stubGlobal("fetch", request);
    render(<NotificationSettingsForm initialSettings={DEFAULT_NOTIFICATION_SETTINGS} />);
    fireEvent.change(screen.getByLabelText("Время отправки (Москва)"), { target: { value: "12:30" } });
    fireEvent.change(screen.getByLabelText("От чего считать срок первого уведомления"), { target: { value: "ISSUED" } });
    fireEvent.change(screen.getByLabelText("Первое уведомление через, дней"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить настройки" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Настройки сохранены."));
    expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ enabled: false, sendTime: "12:30", firstReminderBasis: "ISSUED", firstReminderDays: 3 });
  });

  it("shows server errors without reporting success or losing edits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Нет доступа" }, { status: 403 })));
    render(<NotificationSettingsForm initialSettings={DEFAULT_NOTIFICATION_SETTINGS} />);
    fireEvent.change(screen.getByLabelText("Время отправки (Москва)"), { target: { value: "13:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить настройки" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Нет доступа"));
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByLabelText("Время отправки (Москва)") as HTMLInputElement).value).toBe("13:00");
  });
});
