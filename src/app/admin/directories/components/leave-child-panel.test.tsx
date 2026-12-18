// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LeaveChildPanel } from "./leave-child-panel";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("opens the calculation directly from its standalone button", async () => {
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ settlement: {
    revision: "revision", childName: "Ученик", lastDate: "2026-12-18", status: "ACTIVE", currentGroup: null,
    trialDates: [], periods: [], totalPaidKopeks: 0, totalEarnedKopeks: 0, potentialCreditKopeks: 0, potentialDebtKopeks: 0,
    attendanceWithoutSubscription: [], missingAttendanceDates: [], note: "Предварительный расчёт"
  } }) });
  vi.stubGlobal("fetch", request);
  render(<LeaveChildPanel childId="child" status="ACTIVE" />);
  expect(screen.queryByText("Дополнительные действия")).toBeNull();
  expect(screen.queryByRole("button", { name: "Расчёт ухода" })).toBeNull();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Завершить занятия с перерасчётом" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Завершить занятия с перерасчётом: Ученик" })).toBeTruthy());
  expect(request).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/admin\/children\/child\/exit\?lastDate=/));
  expect(screen.getByRole("dialog", { name: "Завершить занятия с перерасчётом" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
