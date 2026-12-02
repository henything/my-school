import { isTemplateActiveOnDate, templatePeriodWhere, templatesOnDate } from "@/server/schedule/template-period";
import { hasRole } from "@/server/rbac/rbac";
import type { Prisma } from "@/generated/prisma/client";
import { writeAuditLog } from "@/server/audit/audit-service";
import type { CurrentUser } from "@/server/auth/current-user";
import { ensureCurrentMonthSubscriptionForChild } from "@/server/billing/billing-service";
import { getPrisma } from "@/server/db/prisma";
import { countActiveChildren } from "@/server/groups/capacity";
import { serializeParent } from "@/server/parents/parent-service";
import { closeTasksByCondition, ensureGroupOverCapacityTask } from "@/server/tasks/task-service";
import { todayInMoscow, weekdayForDate } from "./attendance-plan";
import { resolveFirstPaidLessonDate } from "./enrollment-dates";
import { setCurrentGroupMembership } from "./group-membership";
import { archiveChildBilling } from "./archive-billing";
import type { CreateChildEnrollmentInput, CreateChildInput, SetChildAttendancePlanInput, UpdateChildInput } from "./schemas";

const childInclude = {
  attendancePlans: { orderBy: { effectiveFrom: "desc" as const } },
  groupMemberships: {
    orderBy: { startDate: "desc" as const },
    include: { group: { select: { id: true, name: true, branch: { select: { name: true } } } } }
  },
  parent: { select: { id: true, fullName: true, phone: true, vkProfileUrl: true } },
  currentGroup: {
    select: {
      id: true,
      name: true,
      address: true,
      capacityLimit: true,
      branch: { select: { id: true, name: true, address: true } },
      mainCoach: { select: { id: true, userId: true, user: { select: { displayName: true } } } },
      children: { select: { id: true, status: true } }
    }
  }
} as const;

type ChildRecord = {
  id: string;
  fullName: string;
  birthDate: Date | null;
  status: string;
  medicalNotes: string | null;
  coachComment: string | null;
  adminComment: string | null;
  admissionStatus: string;
  cachedLessonBalance: number;
  cachedMakeupBalance: number;
  createdAt: Date;
  attendancePlans: Array<{ effectiveFrom: Date; weekday: number | null }>;
  groupMemberships: Array<{
    startDate: Date;
    endDate: Date | null;
    group: { id: string; name: string; branch: { name: string } };
  }>;
  parent: {
    id: string;
    fullName: string | null;
    phone: string | null;
    vkProfileUrl: string | null;
  } | null;
  currentGroup: {
    id: string;
    name: string;
    address: string | null;
    capacityLimit: number;
    branch: { id: string; name: string; address: string | null };
    mainCoach: { id: string; userId: string; user: { displayName: string } };
    children: Array<{ id: string; status: string }>;
  } | null;
};

export function requiresChildStatusChangeComment(previousStatus: string, nextStatus: string | undefined) {
  return Boolean(nextStatus && nextStatus !== previousStatus && ["LEFT", "ARCHIVED"].includes(nextStatus));
}

export function serializeChild(child: ChildRecord) {
  const activeChildrenCount = child.currentGroup ? countActiveChildren(child.currentGroup.children) : 0;

  return {
    id: child.id,
    fullName: child.fullName,
    birthDate: child.birthDate?.toISOString().slice(0, 10) ?? null,
    status: child.status,
    medicalNotes: child.medicalNotes,
    coachComment: child.coachComment,
    adminComment: child.adminComment,
    admissionStatus: child.admissionStatus,
    cachedLessonBalance: child.cachedLessonBalance,
    cachedMakeupBalance: child.cachedMakeupBalance,
    attendancePlans: child.attendancePlans.map((plan) => ({
      effectiveFrom: plan.effectiveFrom.toISOString().slice(0, 10),
      weekday: plan.weekday
    })),
    groupMemberships: child.groupMemberships.map((membership) => ({
      groupId: membership.group.id,
      groupName: membership.group.name,
      branchName: membership.group.branch.name,
      startDate: membership.startDate.toISOString().slice(0, 10),
      endDate: membership.endDate?.toISOString().slice(0, 10) ?? null
    })),
    parent: child.parent,
    currentGroup: child.currentGroup
      ? {
          id: child.currentGroup.id,
          name: child.currentGroup.name,
          address: child.currentGroup.address ?? child.currentGroup.branch.address,
          branch: child.currentGroup.branch,
          mainCoach: {
            id: child.currentGroup.mainCoach.id,
            userId: child.currentGroup.mainCoach.userId,
            displayName: child.currentGroup.mainCoach.user.displayName
          },
          capacityLimit: child.currentGroup.capacityLimit,
          activeChildrenCount,
          isOverCapacity: activeChildrenCount > child.currentGroup.capacityLimit
        }
      : null,
    createdAt: child.createdAt.toISOString()
  };
}

export async function listChildren(currentUser: CurrentUser) {
  const children = await getPrisma().child.findMany({
    where: { schoolId: currentUser.schoolId },
    include: childInclude,
    orderBy: [{ status: "asc" }, { fullName: "asc" }]
  });

  return children.map(serializeChild);
}

export async function createChild(currentUser: CurrentUser, input: CreateChildInput) {
  return getPrisma().$transaction(async (tx) => {
    if (input.parentId) {
      await tx.parent.findFirstOrThrow({
        where: {
          id: input.parentId,
          schoolId: currentUser.schoolId,
          archivedAt: null
        }
      });
    }

    if (input.currentGroupId) {
      await tx.trainingGroup.findFirstOrThrow({
        where: {
          id: input.currentGroupId,
          schoolId: currentUser.schoolId,
          status: { not: "ARCHIVED" }
        }
      });
    }

    if (input.attendanceWeekday != null) {
      if (!input.currentGroupId) throw new Error("Для одного занятия в неделю сначала выберите группу.");
      await assertGroupHasWeekday(tx, currentUser.schoolId, input.currentGroupId, input.attendanceWeekday, input.firstPaidLessonDate ?? todayInMoscow());
    }

    const startDate = await resolveFirstPaidLessonDate(tx, currentUser.schoolId, input.currentGroupId, input.firstPaidLessonDate);

    const child = await tx.child.create({
      data: {
        schoolId: currentUser.schoolId,
        parentId: input.parentId,
        currentGroupId: input.currentGroupId,
        fullName: input.fullName,
        birthDate: input.birthDate,
        status: input.status,
        medicalNotes: input.medicalNotes,
        coachComment: input.coachComment,
        adminComment: input.adminComment,
        admissionStatus: input.admissionStatus,
        attendancePlans: input.attendanceWeekday == null ? undefined : {
          create: { effectiveFrom: startDate, weekday: input.attendanceWeekday }
        }
      },
      include: childInclude
    });

    if (child.status === "ACTIVE" && child.currentGroupId) {
      await setCurrentGroupMembership(tx, child.id, child.currentGroupId, startDate);
    }

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "CHILD_CREATED",
        entityType: "Child",
        entityId: child.id,
        newValue: serializeChild(child)
      },
      tx
    );

    if (child.currentGroup) {
      await ensureGroupOverCapacityTask(tx, {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        groupId: child.currentGroup.id,
        groupName: child.currentGroup.name,
        activeChildrenCount: countActiveChildren(child.currentGroup.children),
        capacityLimit: child.currentGroup.capacityLimit
      });
    }

    await ensureEnrollmentSubscriptions(tx, currentUser, child.id, startDate);

    const refreshedChild = await tx.child.findUniqueOrThrow({
      where: { id: child.id },
      include: childInclude
    });

    return serializeChild(refreshedChild);
  });
}

export async function createChildEnrollment(currentUser: CurrentUser, input: CreateChildEnrollmentInput) {
  return getPrisma().$transaction(async (tx) => {
    let parentId = input.parentId ?? null;
    let createdParent: ReturnType<typeof serializeParent> | null = null;
    const sharedComment = input.comment ?? null;

    if (parentId) {
      await tx.parent.findFirstOrThrow({
        where: {
          id: parentId,
          schoolId: currentUser.schoolId,
          archivedAt: null
        }
      });
    } else if (input.parentFullName || input.parentPhone || input.parentVkProfileUrl || input.parentComment) {
      const parent = await tx.parent.create({
        data: {
          schoolId: currentUser.schoolId,
          fullName: input.parentFullName,
          phone: input.parentPhone,
          vkProfileUrl: input.parentVkProfileUrl,
          comment: input.parentComment ?? sharedComment
        },
        include: { _count: { select: { children: true } } }
      });

      createdParent = serializeParent(parent);
      parentId = parent.id;

      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "PARENT_CREATED",
          entityType: "Parent",
          entityId: parent.id,
          newValue: createdParent
        },
        tx
      );
    }

    if (input.currentGroupId) {
      await tx.trainingGroup.findFirstOrThrow({
        where: {
          id: input.currentGroupId,
          schoolId: currentUser.schoolId,
          status: { not: "ARCHIVED" }
        }
      });
    }

    if (input.attendanceWeekday != null) {
      if (!input.currentGroupId) throw new Error("Для одного занятия в неделю сначала выберите группу.");
      await assertGroupHasWeekday(tx, currentUser.schoolId, input.currentGroupId, input.attendanceWeekday, input.firstPaidLessonDate ?? todayInMoscow());
    }

    const existingTrial = input.trialParticipantId
      ? await tx.trialParticipant.findFirstOrThrow({
          where: { id: input.trialParticipantId, schoolId: currentUser.schoolId },
          include: { lesson: { select: { lessonDate: true } } }
        })
      : null;
    if (existingTrial && (existingTrial.groupId !== input.currentGroupId || existingTrial.status !== "TRIAL_ATTENDED" || existingTrial.convertedChildId)) {
      throw new Error("Выберите посещённый пробник этой группы, который ещё не связан с ребёнком.");
    }
    if (existingTrial?.childName) {
      const trialName = existingTrial.childName.trim().toLocaleLowerCase("ru");
      const childName = input.fullName.trim().toLocaleLowerCase("ru");
      if (!childName.includes(trialName) && !trialName.includes(childName)) {
        throw new Error("Имя выбранного пробника не совпадает с именем ребёнка.");
      }
    }
    if (existingTrial && existingTrial.lesson.lessonDate > todayInMoscow()) {
      throw new Error("Будущее занятие нельзя отметить как уже пройденное пробное.");
    }

    const trialLesson = input.trialLessonId
      ? await tx.lesson.findFirstOrThrow({
          where: { id: input.trialLessonId, schoolId: currentUser.schoolId, groupId: input.currentGroupId ?? undefined, status: { not: "CANCELLED" } },
          select: { id: true, groupId: true, coachId: true, substituteCoachId: true, lessonDate: true }
        })
      : null;
    if (trialLesson && trialLesson.groupId !== input.currentGroupId) {
      throw new Error("Пробное занятие должно быть в выбранной группе.");
    }
    if (trialLesson && trialLesson.lessonDate > todayInMoscow()) {
      throw new Error("Будущее занятие нельзя отметить как уже пройденное пробное.");
    }
    if (trialLesson) {
      const duplicate = await tx.trialParticipant.findFirst({
        where: { schoolId: currentUser.schoolId, lessonId: trialLesson.id, childName: input.fullName },
        select: { id: true }
      });
      if (duplicate) throw new Error("На этом занятии уже есть пробник с таким именем. Выберите существующего пробника.");
    }

    const startDate = await resolveFirstPaidLessonDate(
      tx,
      currentUser.schoolId,
      input.currentGroupId,
      input.firstPaidLessonDate,
      existingTrial?.lesson.lessonDate ?? trialLesson?.lessonDate
    );

    const child = await tx.child.create({
      data: {
        schoolId: currentUser.schoolId,
        parentId,
        currentGroupId: input.currentGroupId,
        fullName: input.fullName,
        birthDate: input.birthDate,
        status: input.status,
        medicalNotes: input.medicalNotes,
        coachComment: input.coachComment ?? sharedComment,
        adminComment: input.adminComment ?? sharedComment,
        admissionStatus: input.admissionStatus,
        attendancePlans: input.attendanceWeekday == null ? undefined : {
          create: { effectiveFrom: startDate, weekday: input.attendanceWeekday }
        }
      },
      include: childInclude
    });

    if (child.status === "ACTIVE" && child.currentGroupId) {
      await setCurrentGroupMembership(tx, child.id, child.currentGroupId, startDate);
    }

    let linkedTrialId: string | null = null;
    if (existingTrial) {
      await tx.trialParticipant.update({
        where: { id: existingTrial.id },
        data: { convertedChildId: child.id, status: "CONVERTED_TO_ACTIVE", trialAttended: true, convertedAt: new Date() }
      });
      linkedTrialId = existingTrial.id;
      await closeTasksByCondition(tx, {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        where: { type: "TRIAL_NEEDS_PROCESSING", relatedEntityType: "TrialParticipant", relatedEntityId: existingTrial.id },
        comment: "Пробник связан с ребёнком при зачислении."
      });
    } else if (trialLesson) {
      const trial = await tx.trialParticipant.create({
        data: {
          schoolId: currentUser.schoolId,
          lessonId: trialLesson.id,
          groupId: trialLesson.groupId,
          coachId: trialLesson.substituteCoachId ?? trialLesson.coachId,
          convertedChildId: child.id,
          childName: child.fullName,
          parentName: child.parent?.fullName ?? null,
          parentPhone: child.parent?.phone ?? null,
          parentVkUrl: child.parent?.vkProfileUrl ?? null,
          status: "CONVERTED_TO_ACTIVE",
          trialAttended: input.trialAttended,
          convertedAt: new Date(),
          createdByUserId: currentUser.id
        }
      });
      linkedTrialId = trial.id;
    }

    if (linkedTrialId) {
      await writeAuditLog({
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "TRIAL_CONVERTED_TO_CHILD",
        entityType: "TrialParticipant",
        entityId: linkedTrialId,
        newValue: { childId: child.id, firstPaidLessonDate: startDate.toISOString().slice(0, 10) }
      }, tx);
    }

    const serializedChild = serializeChild(child);

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "CHILD_CREATED",
        entityType: "Child",
        entityId: child.id,
        newValue: serializedChild
      },
      tx
    );

    if (child.currentGroup) {
      await ensureGroupOverCapacityTask(tx, {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        groupId: child.currentGroup.id,
        groupName: child.currentGroup.name,
        activeChildrenCount: countActiveChildren(child.currentGroup.children),
        capacityLimit: child.currentGroup.capacityLimit
      });
    }

    await ensureEnrollmentSubscriptions(tx, currentUser, child.id, startDate);

    const refreshedChild = await tx.child.findUniqueOrThrow({
      where: { id: child.id },
      include: childInclude
    });

    return {
      child: serializeChild(refreshedChild),
      parent: createdParent
    };
  });
}

export async function updateChild(currentUser: CurrentUser, childId: string, input: UpdateChildInput) {
  return getPrisma().$transaction(async (tx) => {
    const { statusChangeComment, effectiveDate, ...childUpdateData } = input;
    await tx.$queryRaw`SELECT id FROM children WHERE id=${childId}::uuid AND school_id=${currentUser.schoolId}::uuid FOR UPDATE`;
    const existing = await tx.child.findFirstOrThrow({
      where: {
        id: childId,
        schoolId: currentUser.schoolId
      },
      include: childInclude
    });

    const isAdmin = hasRole(currentUser, ["SUPER_ADMIN", "ADMIN"]);
    const isCoach = currentUser.role === "COACH";

    if (effectiveDate && effectiveDate > todayInMoscow()) {
      throw new Error("Дата перевода или ухода не может быть в будущем.");
    }

    if (isCoach) {
      const coachCanAccess = existing.currentGroup?.mainCoach.userId === currentUser.id;
      const attemptedAdminOnlyChange =
        childUpdateData.fullName !== undefined ||
        childUpdateData.parentId !== undefined ||
        childUpdateData.currentGroupId !== undefined ||
        childUpdateData.birthDate !== undefined ||
        childUpdateData.status !== undefined ||
        childUpdateData.adminComment !== undefined ||
        childUpdateData.admissionStatus !== undefined ||
        statusChangeComment !== undefined ||
        effectiveDate !== undefined;

      if (!coachCanAccess || attemptedAdminOnlyChange) {
        throw new Error("Недостаточно прав для изменения карточки ребёнка.");
      }
    }

    if (!isAdmin && !isCoach) {
      throw new Error("Недостаточно прав для изменения карточки ребёнка.");
    }

    if (childUpdateData.status === "LEFT" && existing.status !== "LEFT") {
      throw new Error("Для статуса «Ушёл» используйте действие «Расчёт ухода» в карточке ребёнка: оно проверит табели и счета.");
    }

    if (requiresChildStatusChangeComment(existing.status, childUpdateData.status) && !statusChangeComment) {
      throw new Error("Для статуса LEFT или ARCHIVED нужен комментарий.");
    }

    if (childUpdateData.parentId) {
      await tx.parent.findFirstOrThrow({
        where: {
          id: childUpdateData.parentId,
          schoolId: currentUser.schoolId
        }
      });
    }

    if (childUpdateData.currentGroupId) {
      await tx.trainingGroup.findFirstOrThrow({
        where: {
          id: childUpdateData.currentGroupId,
          schoolId: currentUser.schoolId,
          status: { not: "ARCHIVED" }
        }
      });
    }

    if (childUpdateData.currentGroupId && childUpdateData.currentGroupId !== existing.currentGroup?.id) {
      const today = todayInMoscow();
      const currentPlan = existing.attendancePlans.find((plan) => plan.effectiveFrom <= today);
      const relevantPlans = [currentPlan, ...existing.attendancePlans.filter((plan) => plan.effectiveFrom > today)].filter(
        (plan) => plan !== undefined
      );
      for (const plan of relevantPlans) {
        if (plan.weekday != null) {
          await assertGroupHasWeekday(tx, currentUser.schoolId, childUpdateData.currentGroupId, plan.weekday, plan.effectiveFrom);
        }
      }
    }

    if (childUpdateData.status === "ARCHIVED") {
      childUpdateData.currentGroupId = null;
      await archiveChildBilling(tx, currentUser, existing, statusChangeComment ?? "Архивация ребёнка");
      await closeTasksByCondition(tx, {
        schoolId: currentUser.schoolId, actorUserId: currentUser.id,
        where: { childId, type: { in: ["BILLING_RECONCILIATION_REQUIRED", "CHILD_WITHOUT_ACTIVE_SUBSCRIPTION", "CHILD_NOT_ADMITTED", "CHILD_TOOK_CREDIT_LESSON"] },
          OR: [{ relatedEntityType: null }, { relatedEntityType: { not: "ChildArchiveBilling" } }] },
        comment: "Ребёнок архивирован; операционные напоминания закрыты. Финансовая проверка при архивации сохраняется отдельно."
      });
    }

    const updated = await tx.child.update({
      where: { id: existing.id },
      data: childUpdateData,
      include: childInclude
    });

    if (existing.currentGroup?.id !== updated.currentGroup?.id || existing.status !== updated.status) {
      await setCurrentGroupMembership(
        tx,
        updated.id,
        updated.status === "ACTIVE" ? updated.currentGroupId : null,
        updated.status === "ARCHIVED"
          ? new Date(Math.max((effectiveDate ?? todayInMoscow()).getTime(), ...existing.groupMemberships.filter(m => m.endDate === null).map(m => m.startDate.getTime())))
          : effectiveDate ?? todayInMoscow()
      );
    }

    if (existing.status !== updated.status) {
      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "CHILD_STATUS_UPDATED",
          entityType: "Child",
          entityId: updated.id,
          oldValue: { status: existing.status },
          newValue: { status: updated.status, effectiveDate: (effectiveDate ?? todayInMoscow()).toISOString().slice(0, 10) },
          comment: statusChangeComment
        },
        tx
      );
    }

    if (existing.currentGroup?.id !== updated.currentGroup?.id) {
      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "CHILD_TRANSFERRED",
          entityType: "Child",
          entityId: updated.id,
          oldValue: {
            currentGroupId: existing.currentGroup?.id ?? null,
            currentGroupName: existing.currentGroup?.name ?? null
          },
          newValue: {
            currentGroupId: updated.currentGroup?.id ?? null,
            currentGroupName: updated.currentGroup?.name ?? null,
            effectiveDate: (effectiveDate ?? todayInMoscow()).toISOString().slice(0, 10)
          }
        },
        tx
      );
    }

    if (existing.admissionStatus !== updated.admissionStatus) {
      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "CHILD_ADMISSION_STATUS_UPDATED",
          entityType: "Child",
          entityId: updated.id,
          oldValue: { admissionStatus: existing.admissionStatus },
          newValue: { admissionStatus: updated.admissionStatus }
        },
        tx
      );
    }

    if (existing.coachComment !== updated.coachComment) {
      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "CHILD_COACH_COMMENT_UPDATED",
          entityType: "Child",
          entityId: updated.id,
          oldValue: { coachComment: existing.coachComment },
          newValue: { coachComment: updated.coachComment }
        },
        tx
      );
    }

    if (existing.adminComment !== updated.adminComment) {
      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "CHILD_ADMIN_COMMENT_UPDATED",
          entityType: "Child",
          entityId: updated.id,
          oldValue: { adminComment: existing.adminComment },
          newValue: { adminComment: updated.adminComment }
        },
        tx
      );
    }

    if (existing.medicalNotes !== updated.medicalNotes) {
      await writeAuditLog(
        {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          action: "CHILD_MEDICAL_NOTES_UPDATED",
          entityType: "Child",
          entityId: updated.id,
          oldValue: { medicalNotes: existing.medicalNotes },
          newValue: { medicalNotes: updated.medicalNotes }
        },
        tx
      );
    }

    for (const group of [existing.currentGroup, updated.currentGroup]) {
      if (group) {
        const freshGroup = await tx.trainingGroup.findUniqueOrThrow({
          where: { id: group.id },
          include: { children: { select: { id: true, status: true } } }
        });

        await ensureGroupOverCapacityTask(tx, {
          schoolId: currentUser.schoolId,
          actorUserId: currentUser.id,
          groupId: freshGroup.id,
          groupName: freshGroup.name,
          activeChildrenCount: countActiveChildren(freshGroup.children),
          capacityLimit: freshGroup.capacityLimit
        });
      }
    }

    const subscriptionAnchorDate = new Date();
    if (existing.currentGroup?.id !== updated.currentGroup?.id) {
      await ensureCurrentMonthSubscriptionForChild(tx, currentUser, updated.id, subscriptionAnchorDate);
    }

    const refreshedUpdated = await tx.child.findUniqueOrThrow({
      where: { id: updated.id },
      include: childInclude
    });

    const serialized = serializeChild(refreshedUpdated);

    if (isCoach && !isAdmin) {
      const { cachedLessonBalance, cachedMakeupBalance, ...coachVisibleChild } = serialized;
      void cachedLessonBalance;
      void cachedMakeupBalance;
      return coachVisibleChild;
    }

    return serialized;
  });
}

export async function ensureEnrollmentSubscriptions(
  tx: Prisma.TransactionClient,
  currentUser: CurrentUser,
  childId: string,
  startDate: Date,
  includeElapsedMonths = false
) {
  await ensureCurrentMonthSubscriptionForChild(tx, currentUser, childId, startDate);

  const today = todayInMoscow();
  const currentMonthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  if (includeElapsedMonths) {
    for (let month = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, 1));
      month <= currentMonthStart;
      month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1))) {
      await ensureCurrentMonthSubscriptionForChild(tx, currentUser, childId, month);
    }
  } else if (startDate < currentMonthStart) {
    await ensureCurrentMonthSubscriptionForChild(tx, currentUser, childId, today);
  }
}

export async function setChildAttendancePlan(currentUser: CurrentUser, childId: string, input: SetChildAttendancePlanInput) {
  if (!hasRole(currentUser, ["SUPER_ADMIN", "ADMIN"])) {
    throw new Error("Недостаточно прав для изменения дней посещения.");
  }

  return getPrisma().$transaction(async (tx) => {
    const child = await tx.child.findFirstOrThrow({
      where: { id: childId, schoolId: currentUser.schoolId },
      select: { id: true, currentGroupId: true, attendancePlans: { orderBy: { effectiveFrom: "desc" } } }
    });
    if (!child.currentGroupId) throw new Error("Сначала назначьте ребёнку группу.");
    if (input.effectiveFrom < todayInMoscow()) throw new Error("Новый график нельзя применять задним числом.");

    const alreadyCreatedSubscription = await tx.subscription.findFirst({
      where: { schoolId: currentUser.schoolId, childId, periodEnd: { gte: todayInMoscow() } },
      orderBy: { periodEnd: "desc" },
      select: { periodEnd: true }
    });
    if (alreadyCreatedSubscription && input.effectiveFrom.getUTCDate() !== 1) {
      throw new Error("При уже созданном абонементе новый график начинается с первого числа следующего месяца.");
    }
    if (alreadyCreatedSubscription && input.effectiveFrom <= alreadyCreatedSubscription.periodEnd) {
      throw new Error(`У ребёнка уже есть абонемент до ${alreadyCreatedSubscription.periodEnd.toISOString().slice(0, 10)}. Выберите дату после его окончания.`);
    }

    if (input.weekday != null) {
      await assertGroupHasWeekday(tx, currentUser.schoolId, child.currentGroupId, input.weekday, input.effectiveFrom);
    }

    const existingForDate = child.attendancePlans.find((plan) => plan.effectiveFrom.getTime() === input.effectiveFrom.getTime());
    const plan = await tx.childAttendancePlan.upsert({
      where: { childId_effectiveFrom: { childId, effectiveFrom: input.effectiveFrom } },
      create: { childId, effectiveFrom: input.effectiveFrom, weekday: input.weekday },
      update: { weekday: input.weekday }
    });
    await writeAuditLog({
      schoolId: currentUser.schoolId,
      actorUserId: currentUser.id,
      action: "CHILD_ATTENDANCE_PLAN_UPDATED",
      entityType: "Child",
      entityId: childId,
      oldValue: existingForDate ? { effectiveFrom: existingForDate.effectiveFrom, weekday: existingForDate.weekday } : null,
      newValue: { effectiveFrom: plan.effectiveFrom, weekday: plan.weekday }
    }, tx);
    return { effectiveFrom: plan.effectiveFrom.toISOString().slice(0, 10), weekday: plan.weekday };
  });
}

export async function assertGroupHasWeekday(tx: Prisma.TransactionClient, schoolId: string, groupId: string, weekday: number, from: Date) {
  const templates = templatesOnDate(await tx.scheduleTemplate.findMany({
    where: { schoolId, groupId, status: "ACTIVE", weekday, ...templatePeriodWhere(from) },
    select: { id: true, validFrom: true, validUntil: true }
  }), from);
  if (templates.length > 1) throw new Error("У группы несколько занятий в этот день. Нельзя настроить режим раз в неделю.");
  const lessons = await tx.lesson.findMany({
    where: { schoolId, groupId, lessonDate: { gte: from }, status: { not: "CANCELLED" } },
    select: { lessonDate: true, scheduleTemplate: { select: { validFrom: true, validUntil: true } } }
  });
  const matching = lessons.filter((lesson) => weekdayForDate(lesson.lessonDate) === weekday &&
    (!lesson.scheduleTemplate || (isTemplateActiveOnDate(lesson.scheduleTemplate, from) &&
      isTemplateActiveOnDate(lesson.scheduleTemplate, lesson.lessonDate))));
  if (!matching.length && templates.length === 0) {
    throw new Error("В выбранной группе нет занятий в этот день недели.");
  }
  if (new Set(matching.map((lesson) => lesson.lessonDate.toISOString().slice(0, 10))).size !== matching.length) {
    throw new Error("У группы несколько занятий в этот день. Нельзя настроить режим раз в неделю.");
  }
}
