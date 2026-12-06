import { describe, expect, it } from "vitest";
import { getInvoiceState } from "./invoice-state";

const invoice = { status: "ISSUED" as const, dueDate: new Date("2026-12-10"), amountKopeks: 450000, paidAmountKopeks: 0 };

describe("invoice overdue state", () => {
  it("includes the whole due day in Moscow and starts overdue at midnight", () => {
    expect(getInvoiceState(invoice, new Date("2026-12-10T20:59:59.999Z"))).toMatchObject({ isOverdue: false, overdueDays: 0 });
    expect(getInvoiceState(invoice, new Date("2026-12-10T21:00:00Z"))).toMatchObject({ isOverdue: true, overdueDays: 1 });
  });

  it("preserves partial payment and detects overdue remaining debt", () => {
    expect(getInvoiceState({ ...invoice, status: "PARTIALLY_PAID", paidAmountKopeks: 100000 }, new Date("2026-12-13T10:00:00Z")))
      .toEqual({ status: "PARTIALLY_PAID", isOverdue: true, overdueDays: 3 });
  });

  it.each(["DRAFT", "CANCELLED", "PAID"] as const)("excludes %s even with stale dates and amounts", (status) => {
    expect(getInvoiceState({ ...invoice, status }, new Date("2026-12-13"))).toMatchObject({ isOverdue: false, overdueDays: 0 });
  });

  it("excludes zero and fully settled balances without requiring a status refresh", () => {
    expect(getInvoiceState({ ...invoice, paidAmountKopeks: 450000 }, new Date("2026-12-13"))).toMatchObject({ isOverdue: false });
    expect(getInvoiceState({ ...invoice, amountKopeks: 0 }, new Date("2026-12-13"))).toMatchObject({ isOverdue: false });
  });

  it("stops overdue after a deadline extension and handles old OVERDUE statuses", () => {
    expect(getInvoiceState({ ...invoice, status: "OVERDUE", dueDate: "2026-12-20" }, new Date("2026-12-13")))
      .toEqual({ status: "ISSUED", isOverdue: false, overdueDays: 0 });
    expect(getInvoiceState({ ...invoice, status: "OVERDUE", paidAmountKopeks: 1 }, new Date("2026-12-13")))
      .toEqual({ status: "PARTIALLY_PAID", isOverdue: true, overdueDays: 3 });
  });

  it("includes pending payments until actually confirmed and counts across year boundaries", () => {
    expect(getInvoiceState({ ...invoice, status: "PAYMENT_PENDING", dueDate: "2026-12-31" }, new Date("2027-01-02T10:00:00Z")))
      .toEqual({ status: "PAYMENT_PENDING", isOverdue: true, overdueDays: 2 });
  });
});
