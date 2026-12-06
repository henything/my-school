// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReminderButton } from "./reminder-button";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("manual reminder preview", () => {
  it("shows the message but prevents confirmation when the recipient is not ready", async () => {
    const fetch = vi.fn(async () => Response.json({ id: null, message: "Осталось 2 700 ₽", paymentUrl: "https://example.test/parent/payments", blockedReason: "Нет привязки VK" }));
    vi.stubGlobal("fetch", fetch); render(<ReminderButton parentId="parent" />);
    fireEvent.click(screen.getByRole("button", { name: "Напомнить" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(screen.getByText("Осталось 2 700 ₽")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Подтвердить отправку" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("queues only after explicit confirmation and reports a stale preview error", async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const data = JSON.parse(String(init?.body));
      return data.action === "preview" ? Response.json({ id: "preview", message: "Текст", paymentUrl: "https://example.test", blockedReason: null })
        : Response.json({ error: "Счета изменились" }, { status: 400 });
    });
    vi.stubGlobal("fetch", fetch); render(<ReminderButton parentId="parent" />);
    fireEvent.click(screen.getByRole("button", { name: "Напомнить" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить отправку" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Счета изменились"));
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ action: "confirm", id: "preview" });
  });
});
