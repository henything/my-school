import { isInvoiceOverdue } from "@/server/analytics/debt-summary";
import { todayInMoscow } from "@/server/children/attendance-plan";

type InvoiceForReminder = {
  status: string;
  awaitingTrialSignature: boolean;
  remainingAmountKopeks: number;
  dueDate: string;
  paymentDeadlineAt: string | null;
  periodStart: string | null;
  issuedAt: string;
  parent: { id: string; fullName: string | null; phone: string | null };
};

type Reminder = {
  parent: InvoiceForReminder["parent"];
  overdueKopeks: number;
  months: Map<string, number>;
};

export function buildPaymentReminders(invoices: InvoiceForReminder[], now = new Date()) {
  const today = todayInMoscow(now);
  const families = new Map<string, Reminder>();
  for (const invoice of invoices) {
    if (invoice.awaitingTrialSignature || invoice.remainingAmountKopeks <= 0 ||
        !["ISSUED", "OVERDUE", "PARTIALLY_PAID", "PAYMENT_PENDING"].includes(invoice.status)) continue;
    if (!isInvoiceOverdue({
      dueDate: new Date(invoice.dueDate),
      paymentDeadlineAt: invoice.paymentDeadlineAt ? new Date(invoice.paymentDeadlineAt) : null
    }, today, now)) continue;
    const month = invoice.periodStart?.slice(0, 7) ?? todayInMoscow(new Date(invoice.issuedAt)).toISOString().slice(0, 7);
    const family = families.get(invoice.parent.id) ?? { parent: invoice.parent, overdueKopeks: 0, months: new Map<string, number>() };
    family.overdueKopeks += invoice.remainingAmountKopeks;
    family.months.set(month, (family.months.get(month) ?? 0) + invoice.remainingAmountKopeks);
    families.set(invoice.parent.id, family);
  }
  return [...families.values()].sort((a, b) => b.overdueKopeks - a.overdueKopeks);
}
