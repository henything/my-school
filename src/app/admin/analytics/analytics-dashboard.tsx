'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDownToLine, ChevronRight, RefreshCw, X } from 'lucide-react';
import type { AnalyticsDashboard } from '@/server/analytics/analytics-service';
import { METRIC_LABELS, type DetailRow, type Metric, type MetricKey } from '@/server/analytics/analytics-calculations';
import { SearchableCombobox } from '@/components/ui/searchable-combobox';

const rub = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 });
const money = (value: number) => rub.format(value / 100);
const monthLabel = (month: string) => new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
function format(value: number, unit: Metric['unit']) { return unit === 'money' ? money(value) : unit === 'percent' ? `${value.toLocaleString('ru-RU')}%` : value.toLocaleString('ru-RU'); }
const historyKeys: MetricKey[] = ['receipt', 'debt', 'active', 'new', 'left', 'salary', 'attendance', 'converted'];
export function AnalyticsDashboardView({ dashboard }: { dashboard: AnalyticsDashboard }) {
  const [detailKey, setDetailKey] = useState<MetricKey | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const detail = dashboard.metrics.find(metric => metric.key === detailKey);
  const query = new URLSearchParams(dashboard.filters).toString();
  const updated = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'medium' }).format(new Date(dashboard.generatedAt));
  const refresh = () => startTransition(() => router.refresh());
  function openDetail(key: MetricKey) {
    setDetailKey(key);
    window.setTimeout(() => { document.getElementById('analytics-detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); document.getElementById('analytics-detail-title')?.focus({ preventScroll: true }); }, 0);
  }
  return <div className="grid min-w-0 gap-6" aria-busy={pending}>
    <section className="brand-hero px-5 pb-20 pt-6 sm:px-7">
      <p className="text-sm font-bold text-white/80">Аналитика школы</p>
      <h1 className="mt-2 text-3xl font-extrabold sm:text-4xl">Финансы, ученики и занятия</h1>
      <p className="mt-3 text-white/90">{monthLabel(dashboard.month)} · {dashboard.current ? 'месяц ещё не завершён' : 'полный месяц'}</p>
    </section>
    <section className="panel p-4 sm:p-5" aria-label="Фильтры аналитики">
      <form method="get" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5" key={query}>
        <label className="grid content-start gap-2 text-sm font-bold">Месяц<input type="month" name="month" defaultValue={dashboard.month} min="2000-01" max={new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' }).slice(0, 7)} required className="min-h-11 w-full rounded-xl border border-[var(--line)] bg-white px-3 text-base" /></label>
        {(['branchId', 'groupId', 'coachId'] as const).map((field, index) => {
          const label = ['Филиал', 'Группа', 'Тренер'][index];
          const options = [dashboard.options.branches, dashboard.options.groups, dashboard.options.coaches][index];
          return <div className="grid content-start gap-2 text-sm font-bold" key={field}><span>{label}</span><SearchableCombobox name={field} ariaLabel={label} defaultValue={dashboard.filters[field]} placeholder={`Все: ${label.toLowerCase()}`} emptyValueLabel="Все" options={options.map(option => ({ value: option.id, label: option.name }))} /></div>;
        })}
        <button type="submit" className="min-h-11 self-end rounded-xl bg-[var(--accent)] px-4 py-3 font-bold text-white">Применить</button>
      </form>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--line)] pt-4">
        <button onClick={refresh} disabled={pending} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 font-bold disabled:opacity-50"><RefreshCw size={17} className={pending ? 'animate-spin' : ''} />{pending ? 'Обновление…' : 'Обновить'}</button>
        <a href={`/api/admin/analytics/export?${query}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 font-bold"><ArrowDownToLine size={17} />Скачать Excel</a>
        <a className="inline-flex min-h-11 items-center px-2 text-sm underline" href="/admin/analytics">Сбросить фильтры</a>
        <p className="text-sm text-[var(--muted)]" role="status">Обновлено: {updated} МСК</p>
      </div>
    </section>
    {dashboard.warnings.length > 0 && <aside className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm"><p className="font-bold">Полнота исторических данных</p><ul className="mt-2 list-disc space-y-1 pl-5">{dashboard.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></aside>}
    <p className="text-sm text-[var(--muted)]">Нажмите на показатель, чтобы увидеть его состав. Сравнение — с предыдущим полным календарным месяцем{dashboard.current ? '; текущий месяц показан с начала месяца по сегодня' : ''}.</p>
    <section className="grid gap-3 sm:grid-cols-2" aria-label="Удержания ЮKassa">
      <button onClick={() => openDetail('receipt')} className="metric-card grid gap-2 p-4 text-left"><span className="font-bold">Удержала ЮKassa</span><strong className="text-2xl">{dashboard.receiptReconciliation.feeKopeks === null ? 'Нет данных' : money(dashboard.receiptReconciliation.feeKopeks)}</strong><span className="text-sm text-[var(--muted)]">Фактические удержания, включая НДС · нажмите для списка платежей</span></button>
      <button onClick={() => openDetail('receipt')} className="metric-card grid gap-2 p-4 text-left"><span className="font-bold">После удержаний</span><strong className="text-2xl">{dashboard.receiptReconciliation.netKopeks === null ? 'Нет данных' : money(dashboard.receiptReconciliation.netKopeks)}</strong><span className="text-sm text-[var(--muted)]">Дата выплаты на банковский счёт может отличаться</span></button>
    </section>
    {dashboard.receiptReconciliation.unknownFeeCount > 0 && <p className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">У {dashboard.receiptReconciliation.unknownFeeCount} платежей ЮKassa неизвестна сумма после удержаний. Комиссию и итог не подменяем расчётной ставкой.</p>}
    <nav className="flex flex-wrap gap-3" aria-label="Дополнительные отчёты"><a className="rounded-xl border border-[var(--line)] bg-white px-4 py-3 font-bold" href="/admin/attendance-report">Отчёт по посещаемости и выгрузка Excel →</a><a className="rounded-xl border border-[var(--line)] bg-white px-4 py-3 font-bold" href="/admin/discrepancies">Расхождения, требующие проверки →</a></nav>
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Основные показатели">
      {dashboard.metrics.map(metric => {
        const previous = dashboard.previous.find(item => item.key === metric.key)?.value ?? 0;
        const change = Math.round((metric.value - previous) * 100) / 100;
        return <button key={metric.key} onClick={() => openDetail(metric.key)} aria-expanded={detailKey === metric.key} aria-controls="analytics-detail" className="metric-card grid gap-2 p-4 text-left focus-visible:outline-2 focus-visible:outline-[var(--accent)]" data-tone={metric.key === 'debt' ? 'danger' : 'info'}>
          <span className="flex items-center justify-between gap-2 text-sm font-bold text-[var(--muted)]">{metric.label}<ChevronRight size={16} aria-hidden="true" /></span>
          <span className="text-2xl font-extrabold tabular-nums">{format(metric.value, metric.unit)}</span>
          <span className="text-xs leading-5 text-[var(--muted)]">{metric.note}</span>
          <span className="text-xs font-semibold">К прошлому месяцу: {change > 0 ? '+' : ''}{metric.unit === 'percent' ? `${change.toLocaleString('ru-RU')} п. п.` : format(change, metric.unit)}</span>
        </button>;
      })}
    </section>
    {detail && <section id="analytics-detail" className="panel scroll-mt-4 overflow-hidden" aria-labelledby="analytics-detail-title">
      <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] p-5"><div><h2 id="analytics-detail-title" tabIndex={-1} className="text-xl font-bold">{detail.label}: {format(detail.value, detail.unit)}</h2><p className="mt-2 text-sm text-[var(--muted)]">{detail.note} · Строк: {detail.rows.length}</p></div><button aria-label="Закрыть раскрытие" onClick={() => setDetailKey(null)} className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--line)]"><X size={20} /></button></div>
      <DetailTable key={detail.key} rows={detail.rows} />
    </section>}
    <Panel title="Динамика по месяцам"><table className="data-table min-w-[1050px]"><thead><tr><th>Месяц</th>{historyKeys.map(key => <th key={key}>{METRIC_LABELS[key]}</th>)}</tr></thead><tbody>{dashboard.history.map(row => <tr key={row.month}><td><a className="font-bold text-[var(--accent)] underline" href={`/admin/analytics?${new URLSearchParams({ ...dashboard.filters, month: row.month })}`}>{monthLabel(row.month)}</a></td>{historyKeys.map(key => <td key={key} className="tabular-nums">{format(row.values[key] ?? 0, dashboard.metrics.find(metric => metric.key === key)!.unit)}</td>)}</tr>)}</tbody></table></Panel>
    <Panel title="Группы — ученики, приход и долг"><table className="data-table min-w-[850px]"><thead><tr>{['Группа', 'Филиал', 'Тренер', 'Ученики', 'Приход', 'Долг'].map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{dashboard.groupRows.map(group => <tr key={group.id}><td className="font-bold">{group.name}</td><td>{group.branchName}</td><td>{group.coachName}</td><td>{group.activeChildrenCount}</td><td>{money(group.receiptAmountKopeks)}</td><td>{money(group.debtAmountKopeks)}</td></tr>)}{dashboard.groupRows.length === 0 && <Empty columns={6} />}</tbody></table></Panel>
    <div className="grid min-w-0 gap-5">
      <Panel title="Зарплаты тренеров"><table className="data-table"><thead><tr><th>Тренер</th><th>Оплаченные счета</th><th>Зарплата · 25%</th></tr></thead><tbody>{dashboard.coachRows.map(coach => <tr key={coach.coachId}><td>{coach.coachName}</td><td>{money(coach.invoiceAmountKopeks)}</td><td className="font-bold">{money(coach.salaryAmountKopeks)}</td></tr>)}{dashboard.coachRows.length === 0 && <Empty columns={3} />}</tbody></table></Panel>
      <Panel title="Посещаемость и причины пропусков"><table className="data-table"><thead><tr><th>Отметка</th><th>Количество</th></tr></thead><tbody>{Object.entries(dashboard.reasons).map(([key, count]) => <tr key={key}><td>{{ present: 'Присутствовали', sickness: 'Болезнь, включая неподтверждённую', vacation: 'Отпуск', unexcused: 'Без уважительной причины', other: 'Карантин, мероприятия и прочее' }[key]}</td><td>{count}</td></tr>)}</tbody></table></Panel>
    </div>
    <section className="panel p-5 text-sm leading-6 text-[var(--muted)]"><h2 className="font-bold text-[var(--text)]">Как считаем</h2><p>Приход — по дате поступления денег. Долг и активные ученики — на {dashboard.asOf}. Зарплата — 25% счёта в месяце полной оплаты. Количество оплат после пробного — в месяце первой полной оплаты; процент конверсии — среди пробных выбранного месяца, оплаченных к дате среза. История конверсии может уточняться при исправлении исходных данных.</p></section>
  </div>;
}
function Panel({ title, children }: { title: string; children: React.ReactNode }) { return <section className="panel min-w-0 overflow-hidden"><h2 className="border-b border-[var(--line)] bg-[var(--panel-soft)] px-5 py-4 text-lg font-bold">{title}</h2><div className="table-shell">{children}</div></section>; }
function Empty({ columns }: { columns: number }) { return <tr><td colSpan={columns} className="py-8 text-center text-[var(--muted)]">Нет данных за выбранный период и фильтры.</td></tr>; }
function DetailTable({ rows }: { rows: DetailRow[] }) {
  const [limit, setLimit] = useState(100);
  return <><div className="table-shell"><table className="data-table min-w-[1000px]"><thead><tr>{['Ученик', 'Группа', 'Филиал', 'Тренер', 'Дата', 'Счёт', 'Сумма', 'Пояснение'].map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{rows.slice(0, limit).map((row, index) => <tr key={`${row.id}-${index}`}><td className="font-semibold">{row.child}</td><td>{row.group}</td><td>{row.branch}</td><td>{row.coach}</td><td>{row.date || '—'}</td><td>{row.document || '—'}</td><td>{row.amountKopeks === null ? '—' : money(row.amountKopeks)}</td><td>{row.note || '—'}</td></tr>)}{rows.length === 0 && <Empty columns={8} />}</tbody></table></div>{rows.length > limit && <button className="m-4 min-h-11 rounded-xl border border-[var(--line)] px-4 font-bold" onClick={() => setLimit(limit + 100)}>Показать ещё · осталось {rows.length - limit}</button>}</>;
}
