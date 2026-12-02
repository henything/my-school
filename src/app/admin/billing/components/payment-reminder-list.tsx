import { buildPaymentReminders } from "@/server/billing/payment-reminders";

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const monthLabel = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
const amount = (kopeks: number) => rubles.format(kopeks / 100);

export function PaymentReminderList({ invoices }: { invoices: Parameters<typeof buildPaymentReminders>[0] }) {
  const families = buildPaymentReminders(invoices);
  return <section className="panel" aria-labelledby="payment-reminders-title">
    <div className="border-b border-[var(--line)] px-5 py-4">
      <h2 className="text-lg font-bold" id="payment-reminders-title">Кому напомнить</h2>
      <p className="mt-1 text-sm text-[var(--muted)]">Семьи с просроченными счетами. Свяжитесь с родителем вручную.</p>
    </div>
    {families.length ? <div className="table-shell">
      <table className="data-table min-w-[560px]">
        <thead><tr><th>Родитель</th><th>Долг по месяцам</th><th>Всего просрочено</th></tr></thead>
        <tbody>
          {families.map(family => <tr key={family.parent.id}>
            <td><p className="font-semibold">{family.parent.fullName ?? "Родитель"}</p>
              {family.parent.phone ? <a className="underline" href={`tel:${family.parent.phone}`}>{family.parent.phone}</a> : <p className="text-sm text-[var(--muted)]">Телефон не указан</p>}
            </td>
            <td>{[...family.months].sort(([a], [b]) => a.localeCompare(b)).map(([month, kopeks]) =>
              <div key={month}>{monthLabel.format(new Date(`${month}-01T00:00:00Z`))} · {amount(kopeks)}</div>)}</td>
            <td className="font-bold">{amount(family.overdueKopeks)}</td>
          </tr>)}
        </tbody>
      </table>
    </div> : <p className="px-5 py-4 text-sm text-[var(--muted)]">Просроченных счетов сейчас нет.</p>}
  </section>;
}
