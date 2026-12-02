import { BenefitBreakdown } from "@/components/benefit-breakdown";
import { QrCode } from "lucide-react";
import { StatusBadge } from "@/components/badges";
import { formatDate, formatDateTime } from "@/lib/date-format";
import { requireRole } from "@/server/auth/current-user";
import { listParentInvoices } from "@/server/parents/parent-portal-service";
import { hasYooKassaSecretKey, hasYooKassaShopId } from "@/server/payments/yookassa";
import { InvoiceRefresh, PayButton } from "./pay-button";

const rubFormatter = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2
});

export default async function ParentPaymentsPage() {
  const currentUser = await requireRole(["PARENT"]);
  const invoices = await listParentInvoices(currentUser);
  const onlinePaymentsReady = hasYooKassaShopId() && hasYooKassaSecretKey();

  return (
    <div className="grid gap-6">
      <InvoiceRefresh />
      <section>
        <p className="text-sm font-semibold uppercase text-[var(--accent-strong)]">Кабинет родителя</p>
        <h1 className="mt-2 text-2xl font-bold">Оплаты</h1>
        <p className="mt-2 text-sm text-[var(--muted)]">Оплата через СБП. На телефоне выберите банк, на компьютере отсканируйте QR-код.</p>
      </section>

      <section className="panel">
        <div className="flex items-center gap-2 border-b border-[var(--line)] px-5 py-4">
          <QrCode aria-hidden="true" size={18} />
          <h2 className="text-lg font-bold">Счета</h2>
        </div>
        <div className="table-shell">
          <table className="data-table min-w-[920px]">
            <thead>
              <tr>
                <th>Счёт</th>
                <th>Ребёнок</th>
                <th>Сумма</th>
                <th>Остаток</th>
                <th>Срок</th>
                <th>Статус</th>
                <th>Оплата</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.id}>
                  <td className="font-semibold">{invoice.number}
                    {invoice.periodStart && invoice.periodEnd ? <span className="block text-xs font-normal text-[var(--muted)]">{formatDate(invoice.periodStart)} – {formatDate(invoice.periodEnd)}</span> : null}
                  </td>
                  <td>{invoice.child.fullName}</td>
                  <td>{formatKopeks(invoice.amountKopeks)}<BenefitBreakdown invoice={invoice} /></td>
                  <td className="font-bold">{formatKopeks(invoice.remainingAmountKopeks)}</td>
                  <td>{invoice.awaitingTrialSignature ? "После подписания" : invoice.paymentDeadlineAt ? formatDateTime(invoice.paymentDeadlineAt) + " МСК" : formatDate(invoice.dueDate)}</td>
                  <td>
                    {invoice.awaitingTrialSignature && invoice.status !== "CANCELLED" ? "Ждёт подписания" : <StatusBadge status={invoice.status} />}
                  </td>
                  <td>
                    {invoice.status === "PAID" ? (
                      <span className="font-semibold text-[var(--success)]">Оплачен</span>
                    ) : invoice.status === "CANCELLED" ? (
                      <span className="font-semibold text-[var(--muted)]">Отменён</span>
                    ) : invoice.awaitingTrialSignature ? (
                      <span className="text-[var(--muted)]">Подпишите документы</span>
                    ) : onlinePaymentsReady ? (
                      <PayButton invoiceId={invoice.id} expectedAmountKopeks={invoice.remainingAmountKopeks} />
                    ) : (
                      <span className="font-semibold text-[var(--muted)]">Ждём ключ ЮKassa</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {invoices.length === 0 ? <div className="p-5 text-sm font-semibold text-[var(--muted)]">Счетов пока нет.</div> : null}
        </div>
      </section>
    </div>
  );
}

function formatKopeks(value: number) {
  return rubFormatter.format(value / 100);
}
