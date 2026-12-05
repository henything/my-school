import { QrCode } from "lucide-react";
import { requireRole } from "@/server/auth/current-user";
import { listParentInvoices } from "@/server/parents/parent-portal-service";
import { hasYooKassaSecretKey, hasYooKassaShopId } from "@/server/payments/yookassa";
import { InvoiceRefresh } from "./pay-button";
import { ParentInvoiceList } from "./parent-invoice-list";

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
        <ParentInvoiceList invoices={invoices} onlinePaymentsReady={onlinePaymentsReady} />
      </section>
    </div>
  );
}
