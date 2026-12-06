import type { InvoiceStatus } from "@/generated/prisma/enums";

type InvoiceStateInput = {
  status: InvoiceStatus;
  dueDate: Date | string;
  amountKopeks: number;
  paidAmountKopeks: number;
  awaitingTrialSignature?: boolean;
  paymentDeadlineAt?: Date | string | null;
};

/** Date-only invoice deadlines include the entire due day in Moscow. */
export function getInvoiceState(invoice: InvoiceStateInput, now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const part = (type: string) => today.find((item) => item.type === type)!.value;
  const todayKey = `${part("year")}-${part("month")}-${part("day")}`;
  const dueKey = typeof invoice.dueDate === "string" ? invoice.dueDate.slice(0, 10) : invoice.dueDate.toISOString().slice(0, 10);
  const remaining = invoice.amountKopeks - invoice.paidAmountKopeks;
  // Legacy OVERDUE values describe timing, not the state of payment.
  const status: InvoiceStatus = invoice.status === "OVERDUE"
    ? remaining <= 0 ? "PAID" : invoice.paidAmountKopeks > 0 ? "PARTIALLY_PAID" : "ISSUED"
    : invoice.status;
  const exactDeadline = invoice.paymentDeadlineAt ? new Date(invoice.paymentDeadlineAt) : null;
  const isOverdue = !invoice.awaitingTrialSignature && ["ISSUED", "PAYMENT_PENDING", "PARTIALLY_PAID"].includes(status) && remaining > 0 && (exactDeadline ? exactDeadline <= now : dueKey < todayKey);
  const deadlineKey = exactDeadline ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).format(exactDeadline) : dueKey;
  const overdueDays = isOverdue ? Math.max(1, Math.round((Date.parse(todayKey) - Date.parse(deadlineKey)) / 86_400_000) + (exactDeadline ? 1 : 0)) : 0;
  return { status, isOverdue, overdueDays };
}
