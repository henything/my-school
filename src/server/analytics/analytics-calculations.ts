import { allocateByLessonGroup, type SubscriptionAllocationSource } from './group-allocation';
import { reconcileReceipts, yookassaIncomeKopeks } from './receipt-period';
import { isInvoiceOverdue } from './debt-summary';
// All money is integer kopeks. Date-only lesson/membership fields are UTC dates;
// payment and audit timestamps are instants, with calendar boundaries in Moscow.
export type AnalyticsFilters = { month: string; branchId: string; groupId: string; coachId: string };
export type AnalyticsAudit = { entityId: string | null; entityType: string; action: string; oldValue: unknown; newValue: unknown; createdAt: Date };
export type AnalyticsSource = {
  groups: Array<{ id: string; name: string; status: string; branchId: string; mainCoachId: string; capacityLimit?: number; createdAt: Date; branch: { name: string }; mainCoach: { user: { displayName: string } } }>;
  children: Array<{ id: string; fullName: string; status: string; currentGroupId: string | null; createdAt: Date; groupMemberships: Array<{ groupId: string; startDate: Date; endDate: Date | null }> }>;
  subscriptions: Array<{ id: string; childId: string; groupId?: string | null; lessonSnapshots?: Array<{groupId: string}>; periodStart: Date; periodEnd: Date; createdAt: Date }>;
  invoices: Array<{ id: string; number: string; childId: string; parentId: string; subscriptionId: string | null; status: string; amountKopeks: number; paidAmountKopeks: number; issuedAt: Date; paidAt: Date | null; cancelledAt: Date | null; awaitingTrialSignature?: boolean; dueDate?: Date; paymentDeadlineAt?: Date | null; subscription: ({ periodStart: Date; periodEnd: Date } & Partial<NonNullable<SubscriptionAllocationSource>>) | null }>;
  payments: Array<{ id: string; invoiceId: string; childId: string; status: string; amountKopeks: number; paidAt: Date | null; provider?: string; providerPaymentId?: string | null; subscription?: SubscriptionAllocationSource }>;
  webhookEvents?: Array<{providerPaymentId: string | null; payload: unknown}>;
  trials: Array<{ id: string; childName: string | null; convertedChildId: string | null; groupId: string; status: string; trialAttended?: boolean | null; lesson: { lessonDate: Date; startTime?: string; status: string } }>;
  attendance: Array<{ id: string; childId: string; status: string; finalStatus: string | null; lesson: { id: string; groupId: string; lessonDate: Date; startTime?: string; status: string } }>;
  tasks: Array<{ id: string; title: string; groupId: string | null; createdAt: Date; closedAt: Date | null; status: string }>;
  audits: AnalyticsAudit[];
};
export type DetailRow = { id: string; groupId: string | null; child: string; group: string; branch: string; coach: string; date: string; document: string; amountKopeks: number | null; note: string };
export const METRIC_LABELS = {
  receipt: 'Приход', debt: 'Долг', active: 'Активные ученики', new: 'Новые ученики', left: 'Ушедшие ученики', salary: 'Зарплаты тренеров',
  waiting: 'Ожидают оплаты', overdue: 'Просрочили оплату', paid: 'Оплаченные абонементы', average: 'Средний платёж', debtors: 'Должники',
  trials: 'Состоявшиеся пробные', converted: 'Оплатили после пробного', conversion: 'Конверсия пробных', attendance: 'Посещаемость', unmarked: 'Неотмеченные посещения', tasks: 'Незаполненные табели'
} as const;
export type MetricKey = keyof typeof METRIC_LABELS;
export type Metric = { key: MetricKey; label: string; value: number; unit: 'money' | 'count' | 'percent'; note: string; rows: DetailRow[] };
export const objectValue = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const moscowDayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' });
export const moscowDay = (date: Date) => moscowDayFormatter.format(date);
export const dateDay = (date: Date) => date.toISOString().slice(0, 10);
export function monthOffset(month: string, offset: number) {
  const [year, value] = month.split('-').map(Number);
  return new Date(Date.UTC(year, value - 1 + offset, 1)).toISOString().slice(0, 7);
}
export function monthBounds(month: string, now: Date) {
  const start = new Date(`${month}-01T00:00:00+03:00`);
  const end = new Date(`${monthOffset(month, 1)}-01T00:00:00+03:00`);
  const cutoff = end > now ? new Date(now.getTime() + 1) : end;
  return { start, end, cutoff, day: moscowDay(new Date(cutoff.getTime() - 1)), current: end > now };
}
export function normalizeAnalyticsFilters(params: Record<string, string | string[] | undefined>, now = new Date()): AnalyticsFilters {
  const read = (key: string) => typeof params[key] === 'string' ? params[key] as string : '';
  const month = read('month') || moscowDay(now).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < '2000-01' || month > moscowDay(now).slice(0, 7)) throw new Error('Выберите существующий месяц, не позже текущего.');
  return { month, branchId: read('branchId'), groupId: read('groupId'), coachId: read('coachId') };
}
const total = (rows: DetailRow[]) => rows.reduce((sum, row) => sum + (row.amountKopeks ?? 0), 0);
const percent = (part: number, all: number) => all ? Math.round(part / all * 1000) / 10 : 0;

export function calculateAnalytics(source: AnalyticsSource, filters: AnalyticsFilters, now: Date) {
  const bounds = monthBounds(filters.month, now);
  const { start, cutoff, day } = bounds;
  const inMonth = (date: Date | null) => Boolean(date && date >= start && date < cutoff);
  const hasStarted = (lesson: { lessonDate: Date; startTime?: string }) => !lesson.startTime || new Date(`${dateDay(lesson.lessonDate)}T${lesson.startTime.slice(0, 5)}:00+03:00`) < cutoff;
  const inDays = (date: Date) => dateDay(date) >= `${filters.month}-01` && dateDay(date) <= day;
  const audits = [...source.audits].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const auditIndex = new Map<string, AnalyticsAudit[]>();
  for (const audit of audits) {
    const key = `${audit.entityType}:${audit.entityId}`;
    auditIndex.set(key, [...(auditIndex.get(key) ?? []), audit]);
  }
  function historical<T extends Record<string, unknown>>(type: string, id: string, current: T): T {
    const value = { ...current };
    for (const audit of [...(auditIndex.get(`${type}:${id}`) ?? [])].reverse()) {
      if (audit.createdAt < cutoff) continue;
      for (const [key, old] of Object.entries(objectValue(audit.oldValue))) if (key in value) (value as Record<string, unknown>)[key] = old;
    }
    return value;
  }
  const groups = source.groups.filter(group => group.createdAt < cutoff).map(group => historical('Group', group.id, group));
  const groupIndex = new Map(groups.map(group => [group.id, group]));
  const matchingGroup = (groupId: string | null) => {
    const group = groupIndex.get(groupId ?? '');
    return (!filters.groupId || group?.id === filters.groupId) && (!filters.branchId || group?.branchId === filters.branchId) && (!filters.coachId || group?.mainCoachId === filters.coachId);
  };
  const children = new Map(source.children.map(child => [child.id, child]));
  const childGroup = (childId: string) => {
    const child = children.get(childId);
    const membership = child?.groupMemberships.filter(item => dateDay(item.startDate) <= day && (!item.endDate || dateDay(item.endDate) > day)).sort((a, b) => b.startDate.getTime() - a.startDate.getTime())[0];
    return membership?.groupId ?? child?.currentGroupId ?? [...(child?.groupMemberships ?? [])].filter(item => dateDay(item.startDate) <= day).sort((a,b) => b.startDate.getTime()-a.startDate.getTime())[0]?.groupId ?? null;
  };
  function detail(id: string, childId: string | null, groupId: string | null, date = '', document = '', amountKopeks: number | null = null, note = ''): DetailRow {
    const group = groupIndex.get(groupId ?? '');
    return { id, groupId, child: children.get(childId ?? '')?.fullName ?? '—', group: group?.name ?? 'Без группы', branch: group?.branch.name ?? '—', coach: group?.mainCoach.user.displayName ?? 'Без тренера', date, document, amountKopeks, note };
  }
  const warnings = new Set<string>();
  if (!bounds.current && source.invoices.some(invoice => invoice.paymentDeadlineAt && !invoice.awaitingTrialSignature && invoice.issuedAt < cutoff)) warnings.add('Для счетов после пробного дата допуска к оплате в этом отчёте не восстановлена. Исторический долг может включать счета, которые на дату среза ещё ожидали подписания.');
  const receiptRows: DetailRow[] = [];
  const receiptPayments: Array<{amountKopeks: number; provider: string; providerPaymentId: string | null}> = [];
  const incomeByPaymentId = new Map<string, number>();
  const rawIncomes = new Map<string, number>();
  for (const event of source.webhookEvents ?? []) {
    const income = yookassaIncomeKopeks(event.payload);
    if (event.providerPaymentId && income !== null) rawIncomes.set(event.providerPaymentId, income);
  }
  function allocations(amount: number, childId: string, subscription: Partial<NonNullable<SubscriptionAllocationSource>> | null | undefined) {
    return allocateByLessonGroup(amount, subscription && (subscription.groupId !== undefined || subscription.lessonSnapshots !== undefined) ? {groupId: subscription.groupId ?? null, lessonSnapshots: subscription.lessonSnapshots ?? []} : {groupId: childGroup(childId), lessonSnapshots: []});
  }
  const invoiceIndex = new Map(source.invoices.map(invoice => [invoice.id, invoice]));
  const paymentIndex = new Map<string, AnalyticsSource['payments']>();
  for (const payment of source.payments) {
    if (payment.status !== 'SUCCEEDED' || !payment.paidAt) continue;
    paymentIndex.set(payment.invoiceId, [...(paymentIndex.get(payment.invoiceId) ?? []), payment]);
    if (!inMonth(payment.paidAt)) continue;
    const subscription = payment.subscription ?? invoiceIndex.get(payment.invoiceId)?.subscription;
    const income = payment.providerPaymentId ? rawIncomes.get(payment.providerPaymentId) : undefined;
    const validIncome = income !== undefined && income >= 0 && income <= payment.amountKopeks;
    const allocatedIncomes = validIncome ? new Map(allocations(income, payment.childId, subscription).map(row => [row.groupId, row.amountKopeks])) : new Map<string | null, number>();
    for (const allocation of allocations(payment.amountKopeks, payment.childId, subscription)) {
      if (!matchingGroup(allocation.groupId)) continue;
      receiptRows.push(detail(payment.id, payment.childId, allocation.groupId, moscowDay(payment.paidAt), invoiceIndex.get(payment.invoiceId)?.number ?? '', allocation.amountKopeks));
      const key = `${payment.id}:${allocation.groupId}`;
      receiptPayments.push({ amountKopeks: allocation.amountKopeks, provider: payment.provider ?? 'MANUAL', providerPaymentId: key });
      if (validIncome) incomeByPaymentId.set(key, allocatedIncomes.get(allocation.groupId)!);
    }
  }
  if (source.payments.some(payment => payment.status === 'REFUNDED')) warnings.add('Есть возвращённые платежи: отдельной истории дат возврата в сервисе нет, эти платежи исключены из прихода.');
  const recalculations = new Map<string, AnalyticsAudit[]>();
  for (const audit of audits) {
    if (!['SUBSCRIPTION_AND_INVOICE_RECALCULATED', 'BILLING_CORRECTION_APPLIED'].includes(audit.action) || audit.createdAt < cutoff) continue;
    if (audit.action === 'BILLING_CORRECTION_APPLIED' && objectValue(audit.newValue).kind !== 'INVOICE_AMOUNT') continue;
    const id = objectValue(audit.newValue).invoiceId;
    if (typeof id === 'string') recalculations.set(id, [...(recalculations.get(id) ?? []), audit]);
  }
  const debtRows: DetailRow[] = [], salaryRows: DetailRow[] = [], paidRows: DetailRow[] = [], waitingRows: DetailRow[] = [], overdueRows: DetailRow[] = [];
  const waitingParents = new Set<string>(), overdueParents = new Set<string>();
  const fullyPaid = new Map<string, Date>();
  const eligibleSubscriptions = source.subscriptions.filter(subscription => subscription.createdAt < cutoff && dateDay(subscription.periodStart) <= day && dateDay(subscription.periodEnd) >= `${filters.month}-01` && allocations(1, subscription.childId, subscription).some(row => matchingGroup(row.groupId))).length;
  const paidSubscriptions = new Set<string>();
  const debtorIds = new Set<string>();
  // Archive annulment removes the receivable from every report period; cash
  // remains independently visible in receiptRows, including partial/late payments.
  const archiveCancelledInvoices = new Set(audits.filter(audit => audit.entityType === 'Invoice' && audit.action === 'INVOICE_CANCELLED_ON_CHILD_ARCHIVE').map(audit => audit.entityId));
  for (const invoice of source.invoices) {
    if (invoice.status === 'CANCELLED' && archiveCancelledInvoices.has(invoice.id)) continue;
    if (invoice.awaitingTrialSignature || invoice.issuedAt >= cutoff || invoice.status === 'DRAFT' || (invoice.cancelledAt && invoice.cancelledAt < cutoff) || (invoice.status === 'CANCELLED' && !invoice.cancelledAt)) continue;
    const related = [...(recalculations.get(invoice.id) ?? [])];
    let amount = invoice.amountKopeks;
    for (const audit of related.reverse()) {
      const old = audit.action === 'BILLING_CORRECTION_APPLIED' ? objectValue(audit.newValue).previousValue : objectValue(audit.oldValue).invoiceAmountKopeks;
      if (typeof old === 'number') amount = old;
    }
    const payments = (paymentIndex.get(invoice.id) ?? []).filter(payment => payment.paidAt! < cutoff).sort((a, b) => a.paidAt!.getTime() - b.paidAt!.getTime());
    const paid = payments.reduce((sum, payment) => sum + payment.amountKopeks, 0);
    // Invoice.paidAt also captures invoices settled partly with existing credits.
    const settledAt = invoice.paidAt && invoice.paidAt < cutoff ? invoice.paidAt : null;
    const recordedPaid = (paymentIndex.get(invoice.id) ?? []).reduce((sum, payment) => sum + payment.amountKopeks, 0);
    if (invoice.paidAmountKopeks > recordedPaid) warnings.add('У части счетов неполная история платежей. Текущий долг учитывает остаток счёта; исторический приход и долг могут быть неполными.');
    const paidAtSnapshot = bounds.current ? Math.max(paid, invoice.paidAmountKopeks) : paid;
    const balance = settledAt ? 0 : Math.max(0, amount - paidAtSnapshot);
    let completedAt: Date | null = null;
    let cumulative = 0;
    for (const payment of payments) {
      cumulative += payment.amountKopeks;
      if (amount > 0 && cumulative >= amount) { completedAt = payment.paidAt; break; }
    }
    completedAt ??= settledAt;
    if (invoice.subscriptionId && amount > 0 && completedAt && (!fullyPaid.has(invoice.childId) || completedAt < fullyPaid.get(invoice.childId)!)) fullyPaid.set(invoice.childId, completedAt);
    const invoiceAllocations = allocations(amount, invoice.childId, invoice.subscription);
    const matchingAllocations = invoiceAllocations.filter(row => matchingGroup(row.groupId));
    if (!matchingAllocations.length) continue;
    if (balance > 0) {
      const overdue = invoice.dueDate ? isInvoiceOverdue({ dueDate: invoice.dueDate, paymentDeadlineAt: invoice.paymentDeadlineAt }, new Date(`${day}T00:00:00Z`), new Date(cutoff.getTime() - 1)) : false;
      for (const allocation of allocations(balance, invoice.childId, invoice.subscription)) {
        if (!matchingGroup(allocation.groupId)) continue;
        const row = detail(invoice.id, invoice.childId, allocation.groupId, moscowDay(invoice.issuedAt), invoice.number, allocation.amountKopeks, `Сумма счёта: ${(amount / 100).toFixed(2)} ₽; оплачено к срезу: ${(paidAtSnapshot / 100).toFixed(2)} ₽`);
        debtRows.push(row);
        (overdue ? overdueRows : waitingRows).push(row);
      }
      (overdue ? overdueParents : waitingParents).add(invoice.parentId);
      debtorIds.add(invoice.parentId);
    }
    const subscriptionInMonth = invoice.subscription && dateDay(invoice.subscription.periodStart) <= day && dateDay(invoice.subscription.periodEnd) >= `${filters.month}-01`;
    if (subscriptionInMonth && invoice.subscriptionId && (completedAt || amount === 0)) {
      if (!paidSubscriptions.has(invoice.subscriptionId)) {
        for (const allocation of matchingAllocations) paidRows.push(detail(invoice.id, invoice.childId, allocation.groupId, completedAt ? moscowDay(completedAt) : '', invoice.number, allocation.amountKopeks));
      }
      paidSubscriptions.add(invoice.subscriptionId);
    }
    if (invoice.subscriptionId && amount > 0 && inMonth(completedAt)) {
      for (const allocation of allocations(Math.round(amount / 4), invoice.childId, invoice.subscription)) {
        if (!matchingGroup(allocation.groupId)) continue;
        salaryRows.push(detail(invoice.id, invoice.childId, allocation.groupId, moscowDay(completedAt!), invoice.number, allocation.amountKopeks, `25% от ${(amount / 100).toFixed(2)} ₽`));
      }
    }
  }
  const activeRows: DetailRow[] = [], newRows: DetailRow[] = [], leftRows: DetailRow[] = [];
  for (const child of source.children) {
    const first = [...child.groupMemberships].sort((a, b) => a.startDate.getTime() - b.startDate.getTime())[0]?.startDate;
    const createdAudit = (auditIndex.get(`Child:${child.id}`) ?? []).find(audit => audit.action === 'CHILD_CREATED');
    const statusEvents = (auditIndex.get(`Child:${child.id}`) ?? []).filter(audit => ['CHILD_STATUS_UPDATED', 'CHILD_EXIT_SETTLED'].includes(audit.action)).map((event, index, events) => {
      if (event.action !== 'CHILD_EXIT_SETTLED') return event;
      const previous = events.slice(0,index).reverse().find(item => typeof objectValue(item.newValue).status === 'string');
      const previousStatus = objectValue(previous?.newValue).status ?? objectValue(createdAudit?.newValue).status ?? (first ? 'ACTIVE' : child.status);
      return { ...event, oldValue: { status: previousStatus } };
    });
    if (!first && child.createdAt < cutoff) warnings.add('У части учеников нет истории зачисления: новые ученики для них не определены; активность восстановлена по журналу статусов.');
    if (!first && child.createdAt >= cutoff) continue;
    const groupId = childGroup(child.id);
    if (!matchingGroup(groupId)) continue;
    const initialStatus = objectValue(createdAudit?.newValue).status;
    let status = child.status;
    for (const event of [...statusEvents].reverse()) if (event.createdAt >= cutoff && typeof objectValue(event.oldValue).status === 'string') status = objectValue(event.oldValue).status as string;
    if (createdAudit && createdAudit.createdAt >= cutoff && !statusEvents.length && typeof initialStatus === 'string') status = initialStatus;
    if (status === 'ACTIVE' && (!first || dateDay(first) <= day)) activeRows.push(detail(child.id, child.id, groupId, first ? dateDay(first) : '', '', null, 'Активен на дату среза'));
    if (first && inDays(first)) newRows.push(detail(child.id, child.id, groupId, dateDay(first), '', null, 'Первое зачисление на платные занятия'));
    const departure = statusEvents.find(event => inMonth(event.createdAt) && ['LEFT', 'ARCHIVED'].includes(String(objectValue(event.newValue).status)) && !['LEFT', 'ARCHIVED'].includes(String(objectValue(event.oldValue).status)));
    if (departure) leftRows.push(detail(child.id, child.id, groupId, moscowDay(departure.createdAt), '', null, 'Переведён в ушедшие / архив'));
    if (['LEFT', 'ARCHIVED'].includes(child.status) && !statusEvents.length) warnings.add('Для части ушедших учеников нет даты смены статуса: они не включены в помесячный отчёт об уходах.');
  }
  const attendanceRows: DetailRow[] = [], unmarkedRows: DetailRow[] = [];
  const reasons = { present: 0, sickness: 0, vacation: 0, unexcused: 0, other: 0 };
  const attendanceLabels = { present: 'Присутствовал', sickness: 'Болезнь', vacation: 'Отпуск', unexcused: 'Без уважительной причины', other: 'Другой пропуск' };
  for (const record of source.attendance) {
    if (!inDays(record.lesson.lessonDate) || !hasStarted(record.lesson) || record.lesson.status === 'CANCELLED' || !matchingGroup(record.lesson.groupId)) continue;
    let reason: keyof typeof reasons | null = null;
    if (record.finalStatus === 'ABSENT_SICK_CONFIRMED' || (!record.finalStatus && record.status === 'ABSENT_SICK_PENDING')) reason = 'sickness';
    else if (record.finalStatus === 'ABSENT_VACATION_APPROVED') reason = 'vacation';
    else if (record.finalStatus === 'ABSENT_UNEXCUSED_FINAL' || (!record.finalStatus && record.status === 'ABSENT_UNEXCUSED')) reason = 'unexcused';
    else if (record.finalStatus || record.status === 'ABSENT_QUARANTINE') reason = 'other';
    else if (record.status === 'PRESENT') reason = 'present';
    const row = detail(record.id, record.childId, record.lesson.groupId, dateDay(record.lesson.lessonDate), '', null, reason ? attendanceLabels[reason] : 'Не отмечено');
    if (reason) { reasons[reason]++; attendanceRows.push(row); } else unmarkedRows.push(row);
  }
  const trialRows: DetailRow[] = [], convertedRows: DetailRow[] = [], cohortRows: DetailRow[] = [];
  const convertedChildren = new Set<string>(), cohortChildren = new Set<string>();
  const allTrials = [...source.trials].sort((a, b) => a.lesson.lessonDate.getTime() - b.lesson.lessonDate.getTime());
  for (const trial of allTrials) {
    const held = (trial.trialAttended ?? !['TRIAL_BOOKED', 'TRIAL_NO_SHOW', 'CONTACT_COLLECTED', 'CANCELLED'].includes(trial.status)) && hasStarted(trial.lesson) && trial.lesson.status !== 'CANCELLED' && dateDay(trial.lesson.lessonDate) <= day;
    if (!held) continue;
    const paid = trial.convertedChildId ? fullyPaid.get(trial.convertedChildId) : null;
    const validPaid = paid && moscowDay(paid) >= dateDay(trial.lesson.lessonDate) ? paid : null;
    const row = detail(trial.id, trial.convertedChildId, trial.groupId, dateDay(trial.lesson.lessonDate), '', null, validPaid ? `Первая полная оплата: ${moscowDay(validPaid)}` : 'Первой полной оплаты нет');
    row.child = children.get(trial.convertedChildId ?? '')?.fullName ?? trial.childName ?? 'Без имени';
    if (matchingGroup(trial.groupId) && inDays(trial.lesson.lessonDate)) {
      trialRows.push(row);
      const person = trial.convertedChildId ?? trial.id;
      if (!cohortChildren.has(person)) { cohortChildren.add(person); cohortRows.push(row); }
    }
    if (validPaid && trial.convertedChildId && !convertedChildren.has(trial.convertedChildId)) {
      convertedChildren.add(trial.convertedChildId);
      if (matchingGroup(trial.groupId) && inMonth(validPaid)) convertedRows.push({ ...row, date: moscowDay(validPaid), note: `Пробное: ${dateDay(trial.lesson.lessonDate)}` });
    }
  }
  const convertedCohort = cohortRows.filter(row => row.note.startsWith('Первая полная оплата:')).length;
  const taskRows = source.tasks.filter(task => task.createdAt < cutoff && (!task.closedAt || task.closedAt >= cutoff) && (task.closedAt || !['CLOSED', 'CANCELLED'].includes(task.status)) && matchingGroup(task.groupId)).map(task => detail(task.id, null, task.groupId, moscowDay(task.createdAt), '', null, task.title));
  const includedGroups = groups.filter(group => group.status !== 'ARCHIVED' && matchingGroup(group.id));
  const metrics: Metric[] = [];
  function metric(key: MetricKey, value: number, unit: Metric['unit'], rows: DetailRow[], note: string) { metrics.push({ key, label: METRIC_LABELS[key], value, unit, rows, note }); }
  metric('receipt', total(receiptRows), 'money', receiptRows, 'Успешные платежи по дате поступления');
  metric('debt', total(debtRows), 'money', debtRows, `Неоплаченный остаток на ${day}`);
  metric('waiting', total(waitingRows), 'money', waitingRows, `${waitingParents.size} родителей; срок оплаты ещё не истёк`);
  metric('overdue', total(overdueRows), 'money', overdueRows, `${overdueParents.size} родителей; срок оплаты истёк`);
  metric('active', activeRows.length, 'count', activeRows, `Статус «Активен» на ${day}`);
  metric('new', newRows.length, 'count', newRows, 'По дате первого платного занятия');
  metric('left', leftRows.length, 'count', leftRows, 'По дате перевода в ушедшие или архив');
  metric('salary', total(salaryRows), 'money', salaryRows, '25% полностью оплаченных счетов за абонементы');
  metric('paid', percent(paidSubscriptions.size, eligibleSubscriptions), 'percent', paidRows, `${paidSubscriptions.size} из ${eligibleSubscriptions} абонементов за месяц`);
  metric('average', receiptRows.length ? Math.round(total(receiptRows) / new Set(receiptRows.map(row => row.id)).size) : 0, 'money', receiptRows, 'Сумма прихода / число успешных платежей');
  metric('debtors', debtorIds.size, 'count', debtRows, 'Уникальные родители с неоплаченными счетами');
  metric('trials', trialRows.length, 'count', trialRows, 'Состоявшиеся пробные занятия в месяце');
  metric('converted', convertedRows.length, 'count', convertedRows, 'Первая полная оплата в выбранном месяце');
  metric('conversion', percent(convertedCohort, cohortRows.length), 'percent', cohortRows, `${convertedCohort} из ${cohortRows.length} пробных этого месяца оплачены к дате среза`);
  metric('attendance', percent(reasons.present, attendanceRows.length), 'percent', attendanceRows, `${reasons.present} присутствий / ${attendanceRows.length} отмеченных посещений`);
  metric('unmarked', unmarkedRows.length, 'count', unmarkedRows, 'Не включены в процент посещаемости');
  metric('tasks', taskRows.length, 'count', taskRows, 'Открытые задачи по заполнению табелей на дату среза');
  const groupRows = includedGroups.map(group => {
    const childIds = new Set(activeRows.filter(row => childGroup(row.id) === group.id).map(row => row.id));
    return { id: group.id, name: group.name, branchName: group.branch.name, coachName: group.mainCoach.user.displayName, activeChildrenCount: childIds.size, receiptAmountKopeks: total(receiptRows.filter(row => row.groupId === group.id)), debtAmountKopeks: total(debtRows.filter(row => row.groupId === group.id)) };
  });
  const coachRows = new Map<string, { coachId: string; coachName: string; invoiceAmountKopeks: number; salaryAmountKopeks: number }>();
  for (const row of salaryRows) {
    const invoice = invoiceIndex.get(row.id)!;
    const group = groupIndex.get(row.groupId ?? '');
    const coachId = group?.mainCoachId ?? 'none';
    const existing = coachRows.get(coachId) ?? { coachId, coachName: row.coach, invoiceAmountKopeks: 0, salaryAmountKopeks: 0 };
    existing.salaryAmountKopeks += row.amountKopeks ?? 0;
    existing.invoiceAmountKopeks += allocations(invoice.amountKopeks, invoice.childId, invoice.subscription).find(allocation => allocation.groupId === row.groupId)?.amountKopeks ?? 0;
    coachRows.set(coachId, existing);
  }
  const receiptReconciliation = reconcileReceipts(receiptPayments, incomeByPaymentId);
  return { receiptReconciliation, month: filters.month, asOf: day, current: bounds.current, metrics, groupRows, coachRows: [...coachRows.values()], reasons, warnings: [...warnings] };
}
