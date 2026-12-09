// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TrialCards } from "./trial-cards";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);
const base = { parentName: "Анна", phone: "+79112223344", group: "Группа", date: "09/12/2026", status: "CONVERTED_TO_ACTIVE", detail: <p>Подробности</p> };
const items = [{ ...base, id: "open", childName: "Мария", completed: false }, { ...base, id: "done", childName: "Елизавета", completed: true }];
it("hides completed enrollments by default, preserving searchable history", () => {
 render(<TrialCards items={items} />);
 expect(screen.queryByRole("button", { name: /Елизавета.*Подробнее/ })).toBeNull();
 expect(screen.getByRole("button", { name: /Мария.*Подробнее/ })).toBeTruthy();
 fireEvent.click(screen.getByRole("button", { name: "Завершённые · 1" }));
 expect(screen.getByRole("button", { name: /Елизавета.*Подробнее/ })).toBeTruthy();
 expect(screen.queryByRole("button", { name: /Мария.*Подробнее/ })).toBeNull();
 fireEvent.change(screen.getByRole("searchbox"), { target: { value: "неизвестный" } });
 expect(screen.getByText("По вашему запросу ничего не найдено.")).toBeTruthy();
});
it("finds parents and formatted phone numbers without mounting closed forms", () => {
 render(<TrialCards items={items} />);
 expect(screen.queryByText("Подробности")).toBeNull();
 for (const value of ["Анна", "(911) 222-33-44", "мария"]) {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  expect(screen.getByRole("button", { name: /Мария.*Подробнее/ })).toBeTruthy();
 }
});
