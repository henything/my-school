import { expect, it } from "vitest";
import { buildPaymentReminders } from "./payment-reminders";

it("groups remaining overdue balances by family and billing month using Moscow dates and exact deadlines", () => {
  const parent = { id: "family", fullName: "Родитель", phone: null };
  const invoice = { status: "ISSUED", awaitingTrialSignature: false, remainingAmountKopeks: 45000,
    dueDate: "2026-12-03", paymentDeadlineAt: null, issuedAt: "2026-12-01T10:00:00Z", periodStart: "2026-12-01", parent };
  const invoices = [
    invoice,
    { ...invoice, status: "PARTIALLY_PAID", periodStart: "2026-11-19", remainingAmountKopeks: 5000,
      paymentDeadlineAt: "2026-12-03T19:00:00Z" },
    { ...invoice, awaitingTrialSignature: true, dueDate: "2026-11-03" },
    { ...invoice, status: "CANCELLED" },
    { ...invoice, status: "PAID", remainingAmountKopeks: 0 }
  ];
  expect(buildPaymentReminders(invoices, new Date("2026-12-03T18:59:59Z"))).toEqual([]);
  expect(buildPaymentReminders(invoices, new Date("2026-12-03T20:59:59Z"))[0]?.months).toEqual(new Map([["2026-11", 5000]]));
  expect(buildPaymentReminders(invoices, new Date("2026-12-03T21:00:00Z"))).toEqual([
    { parent, overdueKopeks: 50000, months: new Map([["2026-12", 45000], ["2026-11", 5000]]) }
  ]);
});
