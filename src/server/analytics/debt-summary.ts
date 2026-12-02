import { todayInMoscow } from "@/server/children/attendance-plan";

type DebtInvoice = {
  parentId: string;
  amountKopeks: number;
  paidAmountKopeks: number;
  dueDate: Date;
  paymentDeadlineAt?: Date | null;
};

export function isInvoiceOverdue(invoice: Pick<DebtInvoice, "dueDate" | "paymentDeadlineAt">, today: Date, now: Date) {
  return invoice.paymentDeadlineAt ? invoice.paymentDeadlineAt <= now : invoice.dueDate < today;
}

// Invoice dates are calendar dates. A bill becomes overdue on the next day in Moscow.
// A parent with both overdue and upcoming bills appears in both corresponding groups.
export function summarizeDebt(invoices: DebtInvoice[], today = todayInMoscow(), now = new Date()) {
  const waiting = new Set<string>();
  const overdue = new Set<string>();
  let waitingAmountKopeks = 0;
  let overdueAmountKopeks = 0;
  for (const invoice of invoices) {
    const balance = Math.max(0, invoice.amountKopeks - invoice.paidAmountKopeks);
    if (!balance) continue;
    if (isInvoiceOverdue(invoice, today, now)) {
      overdue.add(invoice.parentId);
      overdueAmountKopeks += balance;
    } else {
      waiting.add(invoice.parentId);
      waitingAmountKopeks += balance;
    }
  }
  return { waitingCount: waiting.size, overdueCount: overdue.size, waitingAmountKopeks, overdueAmountKopeks };
}
