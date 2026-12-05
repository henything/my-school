import type { ReactNode } from "react";
import { BenefitBreakdown } from "@/components/benefit-breakdown";
import { StatusBadge } from "@/components/badges";
import { formatDate, formatDateTime } from "@/lib/date-format";
import type { listParentInvoices } from "@/server/parents/parent-portal-service";
import { PayButton } from "./pay-button";

type ParentInvoice = Awaited<ReturnType<typeof listParentInvoices>>[number];

const rubFormatter = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2
});

export function ParentInvoiceList({ invoices, onlinePaymentsReady }: {
  invoices: ParentInvoice[];
  onlinePaymentsReady: boolean;
}) {
  if (invoices.length === 0) {
    return <p className="p-5 text-sm font-semibold text-[var(--muted)]">Счетов пока нет.</p>;
  }

  return (
    <ul aria-label="Счета на оплату" className="grid gap-4 p-4 sm:p-5"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 26rem), 1fr))" }}>
      {invoices.map((invoice) => (
        <li key={invoice.id} className="min-w-0 rounded-lg border border-[var(--line)] p-4 [overflow-wrap:anywhere] sm:p-5 [&_.badge]:max-w-full [&_.badge]:whitespace-normal">
          <h3 className="text-lg font-bold">{invoice.child.fullName}</h3>
          {invoice.periodStart && invoice.periodEnd ? (
            <p className="mt-1 text-sm text-[var(--muted)]">{formatDate(invoice.periodStart)} – {formatDate(invoice.periodEnd)}</p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-sm text-[var(--muted)]">{invoice.status === "CANCELLED" ? "Сумма счёта" : "Осталось оплатить"}</p>
              <p className="text-2xl font-extrabold">{formatKopeks(invoice.status === "CANCELLED" ? invoice.amountKopeks : invoice.remainingAmountKopeks)}</p>
            </div>
            <div className="min-w-0 text-sm font-semibold">
              {invoice.awaitingTrialSignature && invoice.status !== "CANCELLED"
                ? "Ждёт подписания"
                : <StatusBadge status={invoice.status} />}
            </div>
          </div>

          <div className="mt-4">
            {invoice.status === "PAID" ? (
              <p className="font-semibold text-[var(--success)]">Оплачен</p>
            ) : invoice.status === "CANCELLED" ? (
              <p className="font-semibold text-[var(--muted)]">Отменён</p>
            ) : invoice.awaitingTrialSignature ? (
              <p className="text-sm text-[var(--muted)]">Подпишите документы</p>
            ) : onlinePaymentsReady ? (
              <PayButton invoiceId={invoice.id} expectedAmountKopeks={invoice.remainingAmountKopeks} />
            ) : (
              <p className="text-sm font-semibold text-[var(--muted)]">Ждём ключ ЮKassa</p>
            )}
          </div>

          <dl className="mt-4 grid gap-3 border-t border-[var(--line)] pt-4 text-sm">
            <InvoiceField label="Счёт">{invoice.number}</InvoiceField>
            <InvoiceField label="Сумма счёта">
              {formatKopeks(invoice.amountKopeks)}
              <BenefitBreakdown invoice={invoice} />
            </InvoiceField>
            <InvoiceField label="Срок оплаты">
              {invoice.awaitingTrialSignature ? "После подписания" : invoice.paymentDeadlineAt
                ? formatDateTime(invoice.paymentDeadlineAt) + " МСК" : formatDate(invoice.dueDate)}
            </InvoiceField>
          </dl>
        </li>
      ))}
    </ul>
  );
}

function InvoiceField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}

function formatKopeks(value: number) {
  return rubFormatter.format(value / 100);
}
