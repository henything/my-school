// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EnrollmentStartFields } from "./enrollment-start-fields";

afterEach(cleanup);

function setup() {
  const confirm = vi.fn();
  render(<EnrollmentStartFields trialDate="2026-11-17" dates={["2026-11-19", "2026-11-24", "2026-12-01"]} busy={false}
    confirmLabel="Подтвердить" onConfirm={confirm} />);
  fireEvent.change(screen.getByLabelText("Начало платных занятий"), { target: { value: "DATE" } });
  return { confirm, date: screen.getByLabelText<HTMLInputElement>("Дата начала"), button: screen.getByRole<HTMLButtonElement>("button", { name: "Подтвердить" }) };
}

it("prefills a confirmable date and resolves a calendar date with no lesson to the next matching lesson", () => {
  const { date, button, confirm } = setup();
  expect(date.value).toBe("2026-11-19");
  expect(button.disabled).toBe(false);
  fireEvent.change(date, { target: { value: "2026-11-20" } });
  expect(screen.getByText("Первое платное занятие · 24/11/2026")).toBeTruthy();
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledWith({ weekday: 0, startDate: "2026-11-20", expectedFirstDate: "2026-11-24" });
});

it("keeps the trial free and explains which later dates are available for the selected weekday", () => {
  const { date, button, confirm } = setup();
  fireEvent.change(date, { target: { value: "2026-11-17" } });
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledWith({ weekday: 0, startDate: "2026-11-17", expectedFirstDate: "2026-11-19" });
  fireEvent.change(screen.getByLabelText("График"), { target: { value: "4" } });
  expect(date.max).toBe("2026-11-19");
  fireEvent.change(date, { target: { value: "2026-11-20" } });
  expect(button.disabled).toBe(true);
  expect(screen.getByText(/занятия пока запланированы до 19\/11\/2026/)).toBeTruthy();
});
