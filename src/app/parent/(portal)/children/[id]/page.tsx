import { CalendarDays, History, RefreshCcw, WalletCards } from "lucide-react";
import { StatusBadge } from "@/components/badges";
import { formatDate, formatDateTime, formatLessonDateTime, formatTimeRange } from "@/lib/date-format";
import { labelForEnum } from "@/lib/labels";
import { requireRole } from "@/server/auth/current-user";
import { getParentChildDetail } from "@/server/parents/parent-portal-service";

const rubFormatter = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2
});

type ParentChildPageProps = {
  params: Promise<{ id: string }>;
};

export default async function ParentChildPage({ params }: ParentChildPageProps) {
  const currentUser = await requireRole(["PARENT"]);
  const { id } = await params;
  const child = await getParentChildDetail(currentUser, id);

  return (
    <div className="grid gap-6 [overflow-wrap:anywhere] [&_.badge]:max-w-full [&_.badge]:whitespace-normal">
      <section>
        <p className="text-sm font-semibold uppercase text-[var(--accent-strong)]">{child.currentGroup?.name ?? "Без группы"}</p>
        <h1 className="mt-2 text-2xl font-bold">{child.fullName}</h1>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <SummaryPanel title="Допуск" value={parentAdmissionLabel(child.admissionStatus)} />
        <SummaryPanel title="Остаток занятий" value={`${child.lessonBalance}`} />
        <SummaryPanel title="Переносы" value={`${child.makeupBalance}`} />
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="panel">
          <PanelHeader icon={<CalendarDays aria-hidden="true" size={18} />} title="Ближайшие занятия" />
          <div className="grid gap-3 p-5">
            {child.upcomingLessons.length > 0 ? (
              child.upcomingLessons.map((lesson) => (
                <div key={lesson.id} className="rounded-lg border border-[var(--line)] px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold">
                      {formatLessonDateTime(lesson.lessonDate, lesson.startTime, lesson.endTime)}
                    </div>
                    <StatusBadge status={lesson.status} />
                  </div>
                  <div className="mt-1 text-sm text-[var(--muted)]">
                    {lesson.branch.name} · {lesson.coachName}
                  </div>
                </div>
              ))
            ) : (
              <EmptyState text="Ближайших занятий нет." />
            )}
          </div>
        </div>

        <div className="panel">
          <PanelHeader icon={<WalletCards aria-hidden="true" size={18} />} title="Абонемент и счета" />
          <div className="grid gap-3 p-5">
            {child.latestSubscription ? (
              <div className="rounded-lg border border-[var(--line)] px-4 py-3">
                <div className="font-bold">
                  {formatDate(child.latestSubscription.periodStart)} - {formatDate(child.latestSubscription.periodEnd)}
                </div>
                <div className="mt-2 text-sm text-[var(--muted)]">
                  {child.latestSubscription.plannedLessonsCount} занятий · базовая цена {formatKopeks(child.latestSubscription.baseLessonPriceKopeks)} за занятие
                  <div>Базовая стоимость: {formatKopeks(child.latestSubscription.baseTotalAmountKopeks)}</div>
                  <div>Стоимость после льготы: {formatKopeks(child.latestSubscription.totalAmountKopeks)}</div>
                </div>
                {child.latestSubscription.invoice ? (
                  <div className="mt-3 grid gap-1 border-t border-[var(--line)] pt-3 text-sm">
                    {child.latestSubscription.appliedMakeupCount > 0 ? (
                      <div>Зачтено переносов: {child.latestSubscription.appliedMakeupCount}</div>
                    ) : null}
                    {child.latestSubscription.totalAmountKopeks > child.latestSubscription.invoice.amountKopeks ? (
                      <div>Учтено при выставлении счёта: −{formatKopeks(child.latestSubscription.totalAmountKopeks - child.latestSubscription.invoice.amountKopeks)}</div>
                    ) : null}
                    {child.latestSubscription.invoice.manualAdjustmentKopeks !== 0 ? <div>Ручная корректировка: {child.latestSubscription.invoice.manualAdjustmentKopeks > 0 ? "+" : "−"}{formatKopeks(Math.abs(child.latestSubscription.invoice.manualAdjustmentKopeks))}</div> : null}
                    <div className="font-bold">Выставленный счёт: {formatKopeks(child.latestSubscription.invoice.amountKopeks)}</div>
                    {child.latestSubscription.invoice.awaitingTrialSignature ? <div>Оплата откроется после подписания документов</div> : <div>Осталось оплатить: {formatKopeks(child.latestSubscription.invoice.remainingAmountKopeks)}</div>}
                  </div>
                ) : (
                  <div className="mt-2 text-sm text-[var(--muted)]">Счёт по этому абонементу ещё не выставлен.</div>
                )}
                <div className="mt-3">
                  <StatusBadge status={child.latestSubscription.paymentStatus} />
                </div>
              </div>
            ) : (
              <EmptyState text="Абонемент ещё не создан." />
            )}

            {child.openInvoices.map((invoice) => (
              <div key={invoice.id} className="rounded-lg border border-[#ffe08a] bg-[var(--yellow-soft)] px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold">Счёт {invoice.number}</div>
                  {invoice.awaitingTrialSignature ? "Ждёт подписания" : <StatusBadge status={invoice.status} />}
                </div>
                <div className="mt-1 text-sm text-[var(--muted)]">
                  {invoice.awaitingTrialSignature
                    ? `${formatKopeks(invoice.remainingAmountKopeks)} после подписания документов`
                    : `К оплате ${formatKopeks(invoice.remainingAmountKopeks)} до ${invoice.paymentDeadlineAt ? formatDateTime(invoice.paymentDeadlineAt) + " МСК" : formatDate(invoice.dueDate)}`}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="panel">
          <PanelHeader icon={<History aria-hidden="true" size={18} />} title="История посещений" />
          <ul className="grid gap-3 p-4 sm:p-5" aria-label="История посещений">
            {child.attendance.map((record) => (
              <li key={record.id} className="min-w-0 rounded-lg border border-[var(--line)] p-3">
                <HistoryDetails fields={[
                  ["Дата", formatDate(record.lessonDate)],
                  ["Статус", <StatusBadge key="status" status={record.finalStatus ?? record.status} />],
                  ["Занятие", formatTimeRange(record.startTime, record.endTime)]
                ]} />
              </li>
            ))}
          </ul>
          {child.attendance.length === 0 ? <EmptyState text="Истории посещений пока нет." /> : null}
        </div>

        <div className="panel">
          <PanelHeader icon={<RefreshCcw aria-hidden="true" size={18} />} title="Переносы" />
          <ul className="grid gap-3 p-4 sm:p-5" aria-label="Переносы">
            {child.makeups.map((makeup) => (
              <li key={makeup.id} className="min-w-0 rounded-lg border border-[var(--line)] p-3">
                <HistoryDetails fields={[
                  ["Причина", labelForEnum(makeup.reason)],
                  ["Статус", <StatusBadge key="status" status={makeup.status} />],
                  ["Дата", makeup.assignedDate ? formatDate(makeup.assignedDate) : "—"]
                ]} />
              </li>
            ))}
          </ul>
          {child.makeups.length === 0 ? <EmptyState text="Переносов пока нет." /> : null}
        </div>
      </section>

    </div>
  );
}

function SummaryPanel({ title, value }: { title: string; value: string }) {
  return (
    <div className="panel p-5">
      <div className="text-sm font-semibold text-[var(--muted)]">{title}</div>
      <div className="mt-2 text-2xl font-bold">{value}</div>
    </div>
  );
}

function PanelHeader({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <div className="flex items-center gap-2 border-b border-[var(--line)] px-5 py-4">
      {icon}
      <h2 className="text-lg font-bold">{title}</h2>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return <div className="p-5 text-sm font-semibold text-[var(--muted)]">{text}</div>;
}

function parentAdmissionLabel(status: string) {
  if (status === "ADMITTED") {
    return "Можно посещать";
  }

  if (status === "CREDIT_LESSON_USED") {
    return "Есть занятие в долг";
  }

  return "Нужна оплата";
}

function formatKopeks(value: number) {
  return rubFormatter.format(value / 100);
}

function HistoryDetails({ fields }: { fields: [string, React.ReactNode][] }) {
  return (
    <dl className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 8rem), 1fr))" }}>
      {fields.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt>
          <dd className="mt-1 text-sm">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
