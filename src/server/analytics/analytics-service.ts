import type { InvoiceStatus, PaymentRecordStatus, TaskStatus, TrialStatus } from "@/generated/prisma/enums";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { countActiveChildren } from "@/server/groups/capacity";
import { ADMIN_ROLES, assertRole } from "@/server/rbac/rbac";
import { reconcileReceipts, resolveReceiptPeriod, yookassaIncomeKopeks } from "./receipt-period";
import { summarizeDebt } from "./debt-summary";

const PAID_PAYMENT_STATUS: PaymentRecordStatus = "SUCCEEDED";
const NON_DEBT_INVOICE_STATUSES: InvoiceStatus[] = ["PAID", "CANCELLED"];
const OPEN_TASK_STATUSES: TaskStatus[] = ["OPEN", "IN_PROGRESS"];
const CONVERTED_TRIAL_STATUS: TrialStatus = "CONVERTED_TO_ACTIVE";
const COACH_SALARY_RATE = 0.25;

type AnalyticsGroupRecord = {
  id: string;
  name: string;
  status: string;
  capacityLimit: number;
  branch: { name: string };
  mainCoach: { id: string; user: { displayName: string } };
  children: Array<{ id: string; status: string }>;
};

type MoneyByGroup = {
  groupId: string | null;
  groupName: string;
  branchName: string | null;
  amountKopeks: number;
};

export type AnalyticsDashboard = Awaited<ReturnType<typeof getAnalyticsDashboard>>;

export async function getAnalyticsDashboard(currentUser: CurrentUser, filters: { from?: string; to?: string } = {}) {
  assertRole(currentUser, ADMIN_ROLES);

  const prisma = getPrisma();
  const period = resolveReceiptPeriod(filters);
  const [groups, totalActiveChildren, payments, invoices, subscriptions, trialCount, convertedTrialCount, attendanceNotFilledCount] = await Promise.all([
    prisma.trainingGroup.findMany({
      where: { schoolId: currentUser.schoolId },
      include: {
        branch: { select: { name: true } },
        mainCoach: { select: { id: true, user: { select: { displayName: true } } } },
        children: { select: { id: true, status: true } }
      },
      orderBy: [{ name: "asc" }]
    }),
    prisma.child.count({ where: { schoolId: currentUser.schoolId, status: "ACTIVE" } }),
    prisma.payment.findMany({
      where: { schoolId: currentUser.schoolId, status: PAID_PAYMENT_STATUS, paidAt: { gte: period.start, lt: period.endExclusive } },
      select: {
        amountKopeks: true,
        provider: true,
        providerPaymentId: true,
        subscription: { select: { groupId: true, lessonSnapshots: { select: { groupId: true } } } }
      }
    }),
    prisma.invoice.findMany({
      where: { schoolId: currentUser.schoolId, status: { notIn: NON_DEBT_INVOICE_STATUSES }, awaitingTrialSignature: false },
      select: {
        amountKopeks: true,
        paidAmountKopeks: true,
        dueDate: true,
        paymentDeadlineAt: true,
        parentId: true,
        subscription: { select: { groupId: true, lessonSnapshots: { select: { groupId: true } } } }
      }
    }),
    prisma.subscription.findMany({
      // An entirely cancelled subscription is neither planned revenue nor a salary base.
      where: { schoolId: currentUser.schoolId, OR: [{ invoices: { none: {} } }, { invoices: { some: { status: { not: "CANCELLED" } } } }] },
      select: {
        totalAmountKopeks: true,
        paymentStatus: true,
        groupId: true,
        lessonSnapshots: { select: { groupId: true } }
      }
    }),
    prisma.trialParticipant.count({ where: { schoolId: currentUser.schoolId } }),
    prisma.trialParticipant.count({ where: { schoolId: currentUser.schoolId, status: CONVERTED_TRIAL_STATUS } }),
    prisma.task.count({
      where: {
        schoolId: currentUser.schoolId,
        type: "ATTENDANCE_NOT_FILLED",
        status: { in: OPEN_TASK_STATUSES }
      }
    })
  ]);

  const providerPaymentIds = payments
    .filter((payment) => payment.provider === "YOOKASSA" && payment.providerPaymentId)
    .map((payment) => payment.providerPaymentId!);
  const events = providerPaymentIds.length ? await prisma.paymentWebhookEvent.findMany({
    where: {
      schoolId: currentUser.schoolId,
      provider: "YOOKASSA",
      providerPaymentId: { in: providerPaymentIds },
      eventType: "payment.succeeded",
      signatureValid: true
    },
    select: { providerPaymentId: true, payload: true }
  }) : [];
  const incomeByPaymentId = new Map<string, number>();
  for (const event of events) {
    const income = yookassaIncomeKopeks(event.payload);
    if (event.providerPaymentId && income !== null) incomeByPaymentId.set(event.providerPaymentId, income);
  }
  const receipt = reconcileReceipts(payments, incomeByPaymentId);

  const groupIndex = createGroupIndex(groups);
  const receiptByGroup = createMoneyRows(groupIndex, payments, (payment) => payment.amountKopeks, (payment) => payment.subscription);
  const debtByGroup = createMoneyRows(
    groupIndex,
    invoices,
    (invoice) => Math.max(0, invoice.amountKopeks - invoice.paidAmountKopeks),
    (invoice) => invoice.subscription
  );

  const activeGroups = groups.filter((group) => group.status !== "ARCHIVED");
  const groupRows = activeGroups.map((group) => {
    const activeChildrenCount = countActiveChildren(group.children);
    const receiptAmountKopeks = receiptByGroup.find((row) => row.groupId === group.id)?.amountKopeks ?? 0;
    const debtAmountKopeks = debtByGroup.find((row) => row.groupId === group.id)?.amountKopeks ?? 0;

    return {
      id: group.id,
      name: group.name,
      branchName: group.branch.name,
      coachName: group.mainCoach.user.displayName,
      activeChildrenCount,
      capacityLimit: group.capacityLimit,
      fillPercent: percent(activeChildrenCount, group.capacityLimit),
      receiptAmountKopeks,
      debtAmountKopeks
    };
  });

  const coachRows = Array.from(
    subscriptions.reduce((rows, subscription) => {
      for (const allocation of allocateByLessonGroup(subscription.totalAmountKopeks, subscription)) {
        const group = groupIndex.get(allocation.groupId ?? "");
        const coachId = group?.mainCoach.id ?? "none";
        const existing = rows.get(coachId) ?? {
          coachId,
          coachName: group?.mainCoach.user.displayName ?? "Без тренера",
          subscriptionAmountKopeks: 0,
          salaryAmountKopeks: 0
        };
        existing.subscriptionAmountKopeks += allocation.amountKopeks;
        existing.salaryAmountKopeks = Math.round(existing.subscriptionAmountKopeks * COACH_SALARY_RATE);
        rows.set(coachId, existing);
      }
      return rows;
    }, new Map<string, { coachId: string; coachName: string; subscriptionAmountKopeks: number; salaryAmountKopeks: number }>())
  )
    .map(([, row]) => row)
    .sort((left, right) => right.salaryAmountKopeks - left.salaryAmountKopeks);

  const totalReceiptAmountKopeks = receipt.grossKopeks;
  const totalDebtAmountKopeks = sum(invoices, (invoice) => Math.max(0, invoice.amountKopeks - invoice.paidAmountKopeks));
  const totalCapacity = sum(activeGroups, (group) => group.capacityLimit);
  const paidSubscriptionCount = subscriptions.filter((subscription) => subscription.paymentStatus === "PAID").length;
  const debtorCount = new Set(invoices.filter((invoice) => invoice.amountKopeks > invoice.paidAmountKopeks).map((invoice) => invoice.parentId)).size;
  const debt = summarizeDebt(invoices);
  const averageReceiptKopeks = payments.length > 0 ? Math.round(totalReceiptAmountKopeks / payments.length) : 0;

  return {
    period: { from: period.from, to: period.to },
    receipt,
    totals: {
      totalReceiptAmountKopeks,
      totalDebtAmountKopeks,
      totalActiveChildren,
      totalCapacity,
      fillPercent: percent(totalActiveChildren, totalCapacity),
      paidPercent: percent(paidSubscriptionCount, subscriptions.length),
      debtorCount,
      ...debt,
      averageReceiptKopeks,
      trialCount,
      convertedTrialCount,
      trialConversionPercent: percent(convertedTrialCount, trialCount),
      attendanceNotFilledCount
    },
    receiptByGroup,
    debtByGroup,
    groupRows,
    coachRows
  };
}

function createGroupIndex(groups: AnalyticsGroupRecord[]) {
  return new Map(groups.map((group) => [group.id, group]));
}

type SubscriptionAllocationSource = { groupId: string | null; lessonSnapshots: Array<{ groupId: string }> } | null;

export function allocateByLessonGroup(amountKopeks: number, subscription: SubscriptionAllocationSource) {
  const ids = subscription?.lessonSnapshots.map((snapshot) => snapshot.groupId) ?? [];
  if (!ids.length) return [{ groupId: subscription?.groupId ?? null, amountKopeks }];
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  let allocated = 0;
  return Array.from(counts, ([groupId, count], index) => {
    const amount = index === counts.size - 1 ? amountKopeks - allocated : Math.round(amountKopeks * count / ids.length);
    allocated += amount;
    return { groupId, amountKopeks: amount };
  });
}

function createMoneyRows<T>(groups: Map<string, AnalyticsGroupRecord>, items: T[], amountFor: (item: T) => number, subscriptionFor: (item: T) => SubscriptionAllocationSource): MoneyByGroup[] {
  const rows = new Map<string, MoneyByGroup>();

  for (const item of items) {
    for (const { groupId, amountKopeks } of allocateByLessonGroup(amountFor(item), subscriptionFor(item))) {
    const group = groupId ? groups.get(groupId) : null;
    const key = group?.id ?? "none";
    const row = rows.get(key) ?? {
      groupId: group?.id ?? null,
      groupName: group?.name ?? "Без группы",
      branchName: group?.branch.name ?? null,
      amountKopeks: 0
    };

    row.amountKopeks += amountKopeks;
    rows.set(key, row);
    }
  }

  return Array.from(rows.values()).sort((left, right) => right.amountKopeks - left.amountKopeks);
}

function sum<T>(items: T[], valueFor: (item: T) => number) {
  return items.reduce((total, item) => total + valueFor(item), 0);
}

function percent(value: number, total: number) {
  if (total <= 0) {
    return 0;
  }

  return Math.round((value / total) * 100);
}
