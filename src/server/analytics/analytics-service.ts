import type { CurrentUser } from '@/server/auth/current-user';
import { getPrisma } from '@/server/db/prisma';
import { ADMIN_ROLES, assertRole } from '@/server/rbac/rbac';
import { calculateAnalytics, monthOffset, normalizeAnalyticsFilters } from './analytics-calculations';

export { allocateByLessonGroup } from './group-allocation';

export type AnalyticsDashboard = Awaited<ReturnType<typeof getAnalyticsDashboard>>;
export async function getAnalyticsDashboard(currentUser: CurrentUser, params: Record<string, string | string[] | undefined> = {}, now = new Date()) {
  assertRole(currentUser, ADMIN_ROLES);
  const filters = normalizeAnalyticsFilters(params, now);
  const schoolId = currentUser.schoolId;
  const lessonWindow = { gte: new Date(`${monthOffset(filters.month, -11)}-01T00:00:00Z`), lt: new Date(`${monthOffset(filters.month, 1)}-01T00:00:00Z`) };
  const allocationSelect = { groupId: true, lessonSnapshots: { select: { groupId: true } } } as const;
  // One consistent read snapshot for the dashboard, drilldowns and comparisons.
  const source = await getPrisma().$transaction(async tx => {
    const [groups, children, invoices, payments, trials, attendance, tasks, audits, subscriptions] = await Promise.all([
      tx.trainingGroup.findMany({ where: { schoolId }, select: { id: true, name: true, status: true, branchId: true, mainCoachId: true, createdAt: true, branch: { select: { name: true } }, mainCoach: { select: { user: { select: { displayName: true } } } } }, orderBy: { name: 'asc' } }),
      tx.child.findMany({ where: { schoolId }, select: { id: true, fullName: true, status: true, currentGroupId: true, createdAt: true, groupMemberships: { select: { groupId: true, startDate: true, endDate: true } } }, orderBy: { fullName: 'asc' } }),
      tx.invoice.findMany({ where: { schoolId }, select: { id: true, number: true, childId: true, parentId: true, subscriptionId: true, status: true, amountKopeks: true, paidAmountKopeks: true, issuedAt: true, paidAt: true, cancelledAt: true, awaitingTrialSignature: true, dueDate: true, paymentDeadlineAt: true, subscription: { select: { periodStart: true, periodEnd: true, ...allocationSelect } } } }),
      tx.payment.findMany({ where: { schoolId, status: { in: ['SUCCEEDED', 'REFUNDED'] } }, select: { id: true, invoiceId: true, childId: true, status: true, amountKopeks: true, paidAt: true, provider: true, providerPaymentId: true, subscription: { select: allocationSelect } } }),
      tx.trialParticipant.findMany({ where: { schoolId, lesson: { lessonDate: { lt: lessonWindow.lt } } }, select: { id: true, childName: true, convertedChildId: true, groupId: true, status: true, trialAttended: true, lesson: { select: { lessonDate: true, startTime: true, status: true } } } }),
      tx.attendanceRecord.findMany({ where: { lesson: { schoolId, lessonDate: lessonWindow } }, select: { id: true, childId: true, status: true, finalStatus: true, lesson: { select: { id: true, groupId: true, lessonDate: true, startTime: true, status: true } } } }),
      tx.task.findMany({ where: { schoolId, type: 'ATTENDANCE_NOT_FILLED' }, select: { id: true, title: true, groupId: true, createdAt: true, closedAt: true, status: true } }),
      tx.auditLog.findMany({ where: { schoolId, action: { in: ['CHILD_CREATED', 'CHILD_STATUS_UPDATED', 'CHILD_EXIT_SETTLED', 'GROUP_UPDATED', 'SUBSCRIPTION_AND_INVOICE_RECALCULATED', 'BILLING_CORRECTION_APPLIED', 'INVOICE_CANCELLED_ON_CHILD_ARCHIVE'] } }, select: { entityId: true, entityType: true, action: true, oldValue: true, newValue: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      tx.subscription.findMany({ where: { schoolId, OR: [{ invoices: { none: {} } }, { invoices: { some: { status: { not: 'CANCELLED' } } } }] }, select: { id: true, childId: true, periodStart: true, periodEnd: true, createdAt: true, ...allocationSelect } })
    ]);
    const providerIds = payments.filter(payment => payment.provider === 'YOOKASSA' && payment.providerPaymentId).map(payment => payment.providerPaymentId!);
    const webhookEvents = providerIds.length ? await tx.paymentWebhookEvent.findMany({ where: { schoolId, provider: 'YOOKASSA', providerPaymentId: { in: providerIds }, eventType: 'payment.succeeded', signatureValid: true }, select: { providerPaymentId: true, payload: true }, orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }] }) : [];
    return { groups, children, invoices, payments, trials, attendance, tasks, audits, subscriptions, webhookEvents };
  }, { isolationLevel: 'RepeatableRead' });
  const selected = calculateAnalytics(source, filters, now);
  const previous = calculateAnalytics(source, { ...filters, month: monthOffset(filters.month, -1) }, now);
  const history = Array.from({ length: 12 }, (_, index) => {
    const report = calculateAnalytics(source, { ...filters, month: monthOffset(filters.month, index - 11) }, now);
    return { month: report.month, values: Object.fromEntries(report.metrics.map(metric => [metric.key, metric.value])) };
  }).filter(row => row.month >= '2000-01');
  return {
    ...selected, filters, previous: previous.metrics.map(({ key, value }) => ({ key, value })), history,
    generatedAt: now.toISOString(),
    options: {
      branches: [...new Map(source.groups.map(group => [group.branchId, { id: group.branchId, name: group.branch.name }])).values()],
      groups: source.groups.map(group => ({ id: group.id, name: `${group.name} · ${group.branch.name}` })),
      coaches: [...new Map(source.groups.map(group => [group.mainCoachId, { id: group.mainCoachId, name: group.mainCoach.user.displayName }])).values()]
    }
  };
}
