import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { writeAuditLog } from "@/server/audit/audit-service";
import { todayInMoscow } from "@/server/children/attendance-plan";
import { getPrisma } from "@/server/db/prisma";
import { ADMIN_ROLES, assertRole } from "@/server/rbac/rbac";
import { lessonStartsAt } from "@/server/trials/test-journey-rules";
import { admissionStatusAfterLessonBalance } from "./calculations";
import { applyAvailableCreditsToInvoice } from "./billing-adjustment-service";
import { calculateCreditAwareRecalculation, calculateRecalculatedAmounts, plannedLessonIdsFromHistory, recalculationBlockReason } from "./recalculation";

export async function getRecalculationPreview(currentUser: CurrentUser, subscriptionId: string, tx?: Prisma.TransactionClient) {
  assertRole(currentUser, ADMIN_ROLES);
  return tx ? buildPreview(tx, currentUser, subscriptionId) : getPrisma().$transaction((inner) => buildPreview(inner, currentUser, subscriptionId));
}

/** Internal preview for an already authorized attendance change in the same transaction. */
export async function getRecalculationPreviewInTransaction(tx: Prisma.TransactionClient, currentUser: CurrentUser, subscriptionId: string) {
  return buildPreview(tx, currentUser, subscriptionId);
}

type RecalculationInput = {
  reason: string;
  paidDifferenceAction?: "CREDIT" | "REFUND_DUE";
  expectedLessonIds: string[];
  expectedSubscriptionUpdatedAt: string;
  expectedInvoiceUpdatedAt: string;
};

export async function applyRecalculation(currentUser: CurrentUser, subscriptionId: string, input: RecalculationInput) {
  assertRole(currentUser, ADMIN_ROLES);
  return getPrisma().$transaction((tx) => applyRecalculationInTransaction(tx, currentUser, subscriptionId, input));
}

export async function applyRecalculationInTransaction(tx: Prisma.TransactionClient, currentUser: CurrentUser, subscriptionId: string, input: RecalculationInput) {
    const initial = await tx.subscription.findFirstOrThrow({ where: { id: subscriptionId, schoolId: currentUser.schoolId }, select: { childId: true } });
    // Same order as archive/payment: child -> subscription -> invoice.
    await tx.$queryRaw`SELECT id FROM children WHERE id=${initial.childId}::uuid FOR UPDATE`;
    const child = await tx.child.findFirstOrThrow({ where: { id: initial.childId, schoolId: currentUser.schoolId }, select: { status: true } });
    if (child.status === "ARCHIVED") throw new Error("Ребёнок в архиве. Автоматический пересчёт отменённых счетов недоступен.");
    const initialPreview = await buildPreview(tx, currentUser, subscriptionId);
    await tx.$queryRaw`SELECT "id" FROM "subscriptions" WHERE "id" = ${subscriptionId}::uuid FOR UPDATE`;
    if (initialPreview.invoiceId) {
      await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" = ${initialPreview.invoiceId}::uuid FOR UPDATE`;
    }
    const preview = await buildPreview(tx, currentUser, subscriptionId);
    if (!preview.canApply && !preview.canApplyPaid && !preview.canRefreshScheduleOnly) throw new Error(preview.blockReason ?? "Этот счёт нельзя пересчитать автоматически.");
    if (preview.canApplyPaid && !input.paidDifferenceAction) throw new Error("Выберите зачёт на следующий месяц или сумму к возврату.");
    if (preview.subscriptionUpdatedAt !== input.expectedSubscriptionUpdatedAt ||
        preview.invoiceUpdatedAt !== input.expectedInvoiceUpdatedAt) {
      throw new Error("Счёт или абонемент изменился. Получите новый предварительный расчёт.");
    }
    if (preview.nextLessons.map((lesson) => lesson.id).sort().join(",") !== [...input.expectedLessonIds].sort().join(",")) {
      throw new Error("Занятия изменились после предварительного расчёта. Получите новый расчёт.");
    }

    const delta = preview.nextLessonsCount - preview.previousLessonsCount;
    await tx.subscription.update({
      where: { id: subscriptionId },
      data: {
        plannedLessonsCount: preview.nextLessonsCount,
        totalAmountKopeks: preview.nextTotalKopeks,
        baseTotalAmountKopeks: preview.nextBaseTotalKopeks,
        paymentStatus: preview.canApply ? (preview.nextInvoiceAmountKopeks === 0 ? (preview.appliedCreditKopeks > 0 ? "PAID" : "NOT_INVOICED") : "INVOICED") : undefined,
        paymentStatusComment: `Пересчёт: ${input.reason}`
      }
    });
    if (preview.canApply) {
      await tx.invoice.update({
        where: { id: preview.invoiceId! },
        data: {
          amountKopeks: preview.nextInvoiceAmountKopeks,
          manualBasisKopeks: preview.nextInvoiceBeforeCreditsKopeks,
          amountBeforeDiscountKopeks: preview.nextBaseInvoiceKopeks,
          discountAmountKopeks: preview.nextDiscountAmountKopeks,
          dueDate: preview.nextDueDate ? new Date(`${preview.nextDueDate}T00:00:00.000Z`) : undefined,
          status: preview.nextInvoiceAmountKopeks === 0 ? (preview.appliedCreditKopeks > 0 ? "PAID" : "CANCELLED") : preview.invoiceStatus === "CANCELLED" || preview.creditSettledWithoutCash || (preview.nextDueDate && preview.invoiceStatus === "OVERDUE") ? "ISSUED" : undefined,
          paidAt: preview.nextInvoiceAmountKopeks === 0 && preview.appliedCreditKopeks > 0 ? new Date() : preview.creditSettledWithoutCash ? null : undefined,
          cancelledAt: preview.nextInvoiceAmountKopeks === 0 && preview.appliedCreditKopeks === 0 ? new Date() : null
        }
      });
    }
    if (preview.canApplyPaid || (preview.canApply && preview.additionalCreditKopeks > 0)) {
      const source = await tx.invoice.findUniqueOrThrow({ where: { id: preview.invoiceId! }, select: { parentId: true } });
      await tx.billingAdjustment.create({ data: {
        schoolId: currentUser.schoolId, childId: preview.childId, parentId: source.parentId,
        sourceSubscriptionId: subscriptionId, sourceInvoiceId: preview.invoiceId!,
        kind: preview.canApplyPaid ? input.paidDifferenceAction! : "CREDIT", amountKopeks: preview.additionalCreditKopeks,
        reason: input.reason, createdByUserId: currentUser.id
      } });
      if (!preview.canApplyPaid || input.paidDifferenceAction === "CREDIT") {
        const laterInvoices = await tx.invoice.findMany({
          where: { schoolId: currentUser.schoolId, childId: preview.childId,
            periodStart: { gt: new Date(`${preview.periodEnd}T00:00:00.000Z`) },
            status: { in: ["DRAFT", "ISSUED", "OVERDUE"] } },
          orderBy: { periodStart: "asc" }, select: { id: true }
        });
        for (const laterInvoice of laterInvoices) await applyAvailableCreditsToInvoice(tx, laterInvoice.id);
      }
    }

    await tx.subscriptionLesson.deleteMany({ where: { subscriptionId } });
    if (preview.nextLessons.length) await tx.subscriptionLesson.createMany({ data: preview.nextLessons.map((lesson) => ({
      subscriptionId, lessonId: lesson.id, groupId: lesson.groupId,
      lessonDate: new Date(`${lesson.date}T00:00:00.000Z`)
    })) });

    if (delta !== 0) {
      await tx.lessonBalanceTransaction.create({
        data: {
          schoolId: currentUser.schoolId,
          childId: preview.childId,
          subscriptionId,
          type: "MANUAL_ADJUSTMENT",
          balanceType: "LESSON_BALANCE",
          amount: delta,
          reason: "SUBSCRIPTION_RECALCULATION",
          createdByUserId: currentUser.id,
          comment: input.reason
        }
      });
      await tx.child.update({
        where: { id: preview.childId },
        data: {
          cachedLessonBalance: { increment: delta },
          admissionStatus: admissionStatusAfterLessonBalance(preview.nextBalance, preview.admissionStatus)
        }
      });
    }

    await writeAuditLog({
      schoolId: currentUser.schoolId,
      actorUserId: currentUser.id,
      action: "SUBSCRIPTION_AND_INVOICE_RECALCULATED",
      entityType: "Subscription",
      entityId: subscriptionId,
      oldValue: {
        plannedLessonsCount: preview.originalPlannedLessonsCount,
        totalAmountKopeks: preview.previousTotalKopeks,
        invoiceAmountKopeks: preview.previousInvoiceAmountKopeks
      },
      newValue: {
        plannedLessonsCount: preview.nextLessonsCount,
        totalAmountKopeks: preview.nextTotalKopeks,
        invoiceAmountKopeks: preview.canApply ? preview.nextInvoiceAmountKopeks : preview.previousInvoiceAmountKopeks,
        invoiceId: preview.invoiceId,
        balanceDelta: delta,
        paidDifferenceAction: preview.canApplyPaid ? input.paidDifferenceAction : preview.additionalCreditKopeks > 0 ? "CREDIT" : null,
        paidDifferenceKopeks: preview.additionalCreditKopeks,
        preservedAppliedCreditKopeks: preview.appliedCreditKopeks
      },
      comment: input.reason
    }, tx);

    return buildPreview(tx, currentUser, subscriptionId);
}

async function buildPreview(tx: Prisma.TransactionClient, currentUser: CurrentUser, subscriptionId: string) {
  const subscription = await tx.subscription.findFirstOrThrow({
    where: { id: subscriptionId, schoolId: currentUser.schoolId },
    include: {
      child: {
        select: {
          id: true,
          fullName: true,
          parentId: true,
          cachedLessonBalance: true,
          admissionStatus: true,
          groupMemberships: { select: { groupId: true, startDate: true, endDate: true } },
          attendancePlans: { select: { effectiveFrom: true, weekday: true } }
        }
      },
      invoices: {
        include: { attempts: { select: { id: true, status: true } }, payments: { select: { id: true, status: true } }, billingAdjustmentApplications: { select: { id: true, amountKopeks: true } } },
        orderBy: { createdAt: "desc" }
      },
      lessonSnapshots: { select: { lessonId: true, lessonDate: true, lesson: { select: { startTime: true } } } },
      balanceTransactions: { where: { reason: "LATE_TRIAL_PAYMENT", balanceType: "LESSON_BALANCE" }, select: { amount: true } },
      billingAdjustments: { select: { id: true, amountKopeks: true } }
    }
  });
  const memberships = subscription.child.groupMemberships;
  const groupIds = Array.from(new Set(memberships.map((membership) => membership.groupId)));
  const lessons = groupIds.length > 0 ? await tx.lesson.findMany({
    where: {
      schoolId: currentUser.schoolId,
      groupId: { in: groupIds },
      lessonDate: { gte: subscription.periodStart, lte: subscription.periodEnd },
      status: { not: "CANCELLED" }
    },
    select: { id: true, groupId: true, lessonDate: true, startTime: true }
  }) : [];
  const attendance = groupIds.length > 0 ? await tx.attendanceRecord.findMany({
    where: {
      childId: subscription.childId,
      lesson: {
        schoolId: currentUser.schoolId,
        groupId: { in: groupIds },
        lessonDate: { gte: subscription.periodStart, lte: subscription.periodEnd },
        status: { not: "CANCELLED" }
      }
    },
    select: { lessonId: true, status: true }
  }) : [];
  const trials = await tx.trialParticipant.findMany({
    where: { schoolId: currentUser.schoolId, convertedChildId: subscription.childId },
    select: { lessonId: true }
  });
  const trialLessonIds = new Set(trials.map((trial) => trial.lessonId));
  const nextIds = plannedLessonIdsFromHistory({
    lessons,
    memberships,
    attendancePlans: subscription.child.attendancePlans,
    attendanceRecords: attendance,
    trialLessonIds
  });
  const invoice = subscription.invoices.find((item) => item.status !== "CANCELLED") ?? subscription.invoices.find((item) => item.status === "CANCELLED" && item.amountKopeks === 0) ?? null;
  // Late enrolment already removed these lessons from the balance and issued a credit.
  // Historical PRESENT marks can reintroduce them even after the membership moved.
  const lateCount = Math.max(0, -subscription.balanceTransactions.reduce((sum, entry) => sum + entry.amount, 0));
  const cutoff = lateCount > 0 ? invoice?.paidAt : null;
  if (cutoff) {
    for (const lesson of lessons) {
      if (lessonStartsAt(lesson) <= cutoff) nextIds.delete(lesson.id);
    }
  }
  // Once snapshots are refreshed the excluded lessons are gone, so future
  // recalculations must not subtract the late-payment balance movement again.
  const previousSnapshots = cutoff ? subscription.lessonSnapshots.filter(snapshot =>
    lessonStartsAt({ lessonDate: snapshot.lessonDate, startTime: snapshot.lesson.startTime }) > cutoff
  ) : subscription.lessonSnapshots;
  const alreadyDeducted = Math.min(lateCount, subscription.lessonSnapshots.length - previousSnapshots.length);
  const previousLessonsCount = subscription.plannedLessonsCount - alreadyDeducted;
  const nextLessons = lessons.filter((lesson) => nextIds.has(lesson.id)).map((lesson) => ({ id: lesson.id, groupId: lesson.groupId, date: lesson.lessonDate.toISOString().slice(0, 10) }));
  const nextLessonsCount = nextIds.size;
  const makeupDiscount = await tx.lessonBalanceTransaction.aggregate({
    where: {
      subscriptionId,
      type: "MAKEUP_USED",
      balanceType: "MAKEUP_BALANCE",
      reason: "INVOICE_DISCOUNT"
    },
    _sum: { amount: true }
  });
  const appliedMakeupCount = -(makeupDiscount._sum.amount ?? 0);
  const { nextTotalKopeks, nextInvoiceAmountKopeks: nextInvoiceBeforeCreditsKopeks } = calculateRecalculatedAmounts({
    previousLessonsCount: subscription.plannedLessonsCount,
    previousTotalKopeks: subscription.totalAmountKopeks,
    unitPriceKopeks: subscription.lessonPriceKopeks,
    nextLessonsCount,
    appliedMakeupCount
  });
  const nextBaseTotalKopeks = subscription.baseLessonPriceKopeks != null ? subscription.baseLessonPriceKopeks * nextLessonsCount : nextTotalKopeks;
  const nextBaseInvoiceKopeks = nextLessonsCount > 0 ? Math.round(nextBaseTotalKopeks * Math.max(0, nextLessonsCount - appliedMakeupCount) / nextLessonsCount) : 0;
  const activeInvoicesCount = subscription.invoices.filter((item) => item.status !== "CANCELLED").length;
  const appliedCreditKopeks = invoice?.billingAdjustmentApplications.reduce((sum, application) => sum + application.amountKopeks, 0) ?? 0;
  const existingAdjustmentsKopeks = subscription.billingAdjustments.reduce((sum, adjustment) => sum + adjustment.amountKopeks, 0);
  const { nextInvoiceAmountKopeks, nextDiscountAmountKopeks, additionalCreditKopeks } = calculateCreditAwareRecalculation({
    invoiceBeforeCreditsKopeks: nextInvoiceBeforeCreditsKopeks,
    baseInvoiceKopeks: nextBaseInvoiceKopeks,
    manualAdjustmentKopeks: invoice?.manualAdjustmentKopeks ?? 0,
    appliedCreditKopeks,
    paidAmountKopeks: invoice?.paidAmountKopeks ?? 0,
    existingAdjustmentsKopeks
  });
  // Terminal unpaid checkout records are history, not evidence that money was received.
  // Keep both sources guarded if a provider update has reached only one of them.
  const paymentCount = (invoice?.payments.filter(payment => payment.status === "SUCCEEDED" || payment.status === "REFUNDED").length ?? 0) +
    (invoice?.attempts.filter(attempt => attempt.status === "SUCCEEDED").length ?? 0);
  const attemptCount = (invoice?.attempts.filter(attempt => ["CREATED", "REDIRECTED", "PENDING"].includes(attempt.status)).length ?? 0) +
    (invoice?.payments.filter(payment => payment.status === "PENDING").length ?? 0);
  const creditSettledWithoutCash = invoice?.status === "PAID" && invoice.amountKopeks === 0 &&
    invoice.paidAmountKopeks === 0 && paymentCount === 0 && attemptCount === 0 && appliedCreditKopeks > 0;

  const delta = nextLessonsCount - previousLessonsCount;
  const nextBalance = subscription.child.cachedLessonBalance + delta;
  const today = todayInMoscow();
  const nextDueDate = invoice && invoice.dueDate < today && (delta !== 0 || invoice.amountKopeks !== nextInvoiceAmountKopeks)
    ? new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 7)).toISOString().slice(0, 10)
    : null;

  const oldIds = new Set(previousSnapshots.map((snapshot) => snapshot.lessonId));
  const snapshotComplete = subscription.lessonSnapshots.length === subscription.plannedLessonsCount;
  const lessonSnapshotChanged = oldIds.size !== nextIds.size || [...nextIds].some((id) => !oldIds.has(id));

  const blockReason = invoice?.status === "CANCELLED" && subscription.invoices.length > 1
    ? "У абонемента несколько старых счетов. Проверьте их перед повторным выставлением."
    : existingAdjustmentsKopeks > 0 && nextTotalKopeks > subscription.totalAmountKopeks
    ? "По прежнему расчёту уже создан зачёт или сумма к возврату. Увеличение начисления требует ручной проверки."
    : invoice?.status === "PAID" && !creditSettledWithoutCash && nextTotalKopeks > subscription.totalAmountKopeks
    ? "Начисление увеличилось по уже оплаченному месяцу. Нужна проверка администратора; автоматическая доплата не выставляется."
    : recalculationBlockReason({
    hasInvoice: Boolean(invoice),
    activeInvoicesCount,
    invoiceStatus: invoice?.status ?? null,
    paidAmountKopeks: invoice?.paidAmountKopeks ?? 0,
    paymentCount,
    attemptCount,
    nextLessonsCount,
    nextInvoiceAmountKopeks,
    nextBalance,
    creditSettledWithoutCash,
    unchanged: delta === 0 && subscription.totalAmountKopeks === nextTotalKopeks && invoice?.amountKopeks === nextInvoiceAmountKopeks && additionalCreditKopeks === 0 && !lessonSnapshotChanged
    });
  const paidDifferenceKopeks = additionalCreditKopeks;
  const canApplyPaid = invoice?.status === "PAID" && !creditSettledWithoutCash && paidDifferenceKopeks > 0 &&
    attemptCount === 0 && !invoice.payments.some(payment => payment.status === "REFUNDED") &&
    activeInvoicesCount === 1 && nextBalance >= -1 &&
    nextTotalKopeks <= subscription.totalAmountKopeks;
  // Paid invoices remain immutable, but equal-price schedule replacements still need fresh attribution.
  const canRefreshScheduleOnly = invoice?.status === "PAID" && !creditSettledWithoutCash && activeInvoicesCount === 1 &&
    lessonSnapshotChanged && delta === 0 && nextTotalKopeks === subscription.totalAmountKopeks &&
    paidDifferenceKopeks === 0 && nextBalance >= -1;

  return {
    subscriptionId,
    subscriptionUpdatedAt: subscription.updatedAt.toISOString(),
    invoiceId: invoice?.id ?? null,
    invoiceUpdatedAt: invoice?.updatedAt.toISOString() ?? null,
    invoiceNumber: invoice?.number ?? null,
    invoiceStatus: invoice?.status ?? null,
    childId: subscription.childId,
    childName: subscription.child.fullName,
    admissionStatus: subscription.child.admissionStatus,
    periodStart: subscription.periodStart.toISOString().slice(0, 10),
    periodEnd: subscription.periodEnd.toISOString().slice(0, 10),
    originalPlannedLessonsCount: subscription.plannedLessonsCount,
    previousLessonsCount,
    nextLessonsCount,
    nextLessons,
    previousLessonDates: snapshotComplete ? previousSnapshots.map((snapshot) => snapshot.lessonDate.toISOString().slice(0, 10)).sort() : null,
    addedLessonDates: snapshotComplete ? nextLessons.filter((lesson) => !oldIds.has(lesson.id)).map((lesson) => lesson.date).sort() : null,
    removedLessonDates: snapshotComplete ? previousSnapshots.filter((snapshot) => !nextIds.has(snapshot.lessonId)).map((snapshot) => snapshot.lessonDate.toISOString().slice(0, 10)).sort() : null,
    previousTotalKopeks: subscription.totalAmountKopeks,
    nextTotalKopeks,
    nextBaseTotalKopeks,
    nextBaseInvoiceKopeks,
    discountPercent: subscription.discountPercent,
    previousInvoiceAmountKopeks: invoice?.amountKopeks ?? null,
    nextInvoiceAmountKopeks,
    nextInvoiceBeforeCreditsKopeks,
    nextDiscountAmountKopeks,
    appliedCreditKopeks,
    manualAdjustmentKopeks: invoice?.manualAdjustmentKopeks ?? 0,
    additionalCreditKopeks,
    creditSettledWithoutCash,
    paidAmountKopeks: invoice?.paidAmountKopeks ?? 0,
    appliedMakeupCount,
    currentBalance: subscription.child.cachedLessonBalance,
    nextBalance,
    nextDueDate,
    canApply: blockReason === null,
    canApplyPaid,
    canRefreshScheduleOnly,
    lessonSnapshotChanged,
    paidDifferenceKopeks,
    blockReason: canApplyPaid || canRefreshScheduleOnly ? null : blockReason,
    historyWarning: "Проверьте историю групп и табели за период: старые даты участия могли восстановиться частично."
  };
}
