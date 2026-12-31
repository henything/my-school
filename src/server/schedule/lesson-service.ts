import type { LessonChangeReason, LessonStatus } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";
import { writeAuditLog } from "@/server/audit/audit-service";
import { applyRecalculationInTransaction, getRecalculationPreviewInTransaction } from "@/server/billing/recalculation-service";
import { ensureMonthlySubscriptionsForGroup } from "@/server/billing/billing-service";
import { todayInMoscow } from "@/server/children/attendance-plan";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { ADMIN_ROLES, hasRole } from "@/server/rbac/rbac";
import {
  buildAcademicYearLessonCandidates,
  buildAcademicYearMonthKeys,
  buildLessonCandidates,
  dateToKey,
  formatAcademicYear,
  type LessonCandidate
} from "./generation";
import type {
  CancelLessonInput,
  CreateLessonInput,
  CreateScheduleTemplateInput,
  GenerateAcademicYearInput,
  GenerateMonthInput,
  MoveLessonInput,
  SubstituteLessonInput
} from "./schemas";

const templateInclude = {
  group: { select: { id: true, name: true } },
  branch: { select: { id: true, name: true } },
  coach: { select: { id: true, userId: true, user: { select: { displayName: true, login: true, status: true } } } }
} as const;

const lessonInclude = {
  group: { select: { id: true, name: true } },
  branch: { select: { id: true, name: true } },
  coach: { select: { id: true, userId: true, user: { select: { displayName: true, login: true, status: true } } } },
  substituteCoach: { select: { id: true, userId: true, user: { select: { displayName: true, login: true, status: true } } } },
  scheduleTemplate: { select: { id: true, weekday: true } }
} as const;

type TemplateRecord = {
  id: string;
  weekday: number;
  startTime: string;
  endTime: string;
  status: string;
  createdAt: Date;
  validFrom?: Date | null;
  validUntil?: Date | null;
  group: { id: string; name: string };
  branch: { id: string; name: string };
  coach: { id: string; userId: string; user: { displayName: string; login: string; status: string } };
};

type LessonRecord = {
  id: string;
  lessonDate: Date;
  startTime: string;
  endTime: string;
  status: LessonStatus;
  changeReason: LessonChangeReason | null;
  changeComment: string | null;
  createdAt: Date;
  group: { id: string; name: string };
  branch: { id: string; name: string };
  coach: { id: string; userId: string; user: { displayName: string; login: string; status: string } };
  substituteCoach: { id: string; userId: string; user: { displayName: string; login: string; status: string } } | null;
  scheduleTemplate: { id: string; weekday: number } | null;
};

type LessonGenerationResult = {
  createdIds: string[];
  duplicateKeys: string[];
};

function serializeCoach(coach: LessonRecord["coach"] | NonNullable<LessonRecord["substituteCoach"]>) {
  return {
    id: coach.id,
    userId: coach.userId,
    displayName: coach.user.displayName,
    login: coach.user.login,
    status: coach.user.status
  };
}

export function serializeScheduleTemplate(template: TemplateRecord) {
  return {
    id: template.id,
    weekday: template.weekday,
    startTime: template.startTime,
    endTime: template.endTime,
    status: template.status,
    group: template.group,
    branch: template.branch,
    coach: serializeCoach(template.coach),
    createdAt: template.createdAt.toISOString(),
    validFrom: template.validFrom?.toISOString().slice(0, 10) ?? null,
    validUntil: template.validUntil?.toISOString().slice(0, 10) ?? null
  };
}

export function serializeLesson(lesson: LessonRecord) {
  return {
    id: lesson.id,
    lessonDate: dateToKey(lesson.lessonDate),
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    status: lesson.status,
    changeReason: lesson.changeReason,
    changeComment: lesson.changeComment,
    group: lesson.group,
    branch: lesson.branch,
    coach: serializeCoach(lesson.coach),
    substituteCoach: lesson.substituteCoach ? serializeCoach(lesson.substituteCoach) : null,
    scheduleTemplate: lesson.scheduleTemplate,
    createdAt: lesson.createdAt.toISOString()
  };
}

export async function listScheduleTemplates(currentUser: CurrentUser) {
  const templates = await getPrisma().scheduleTemplate.findMany({
    where: { schoolId: currentUser.schoolId },
    include: templateInclude,
    orderBy: [{ status: "asc" }, { weekday: "asc" }, { startTime: "asc" }]
  });

  return templates.map(serializeScheduleTemplate);
}

export async function createScheduleTemplate(currentUser: CurrentUser, input: CreateScheduleTemplateInput) {
  assertAdmin(currentUser);

  return getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM groups WHERE id = ${input.groupId}::uuid AND school_id = ${currentUser.schoolId}::uuid FOR UPDATE`;
    if (await tx.lesson.count({ where: { schoolId: currentUser.schoolId, groupId: input.groupId, status: { not: "CANCELLED" }, lessonDate: { gte: todayInMoscow() } } })) {
      throw new Error("У группы уже сформированы занятия. Используйте «Изменить расписание с даты», чтобы пересчитать занятия и счета вместе.");
    }
    if (await tx.scheduleTemplate.count({ where: { schoolId: currentUser.schoolId, groupId: input.groupId, weekday: input.weekday,
      startTime: input.startTime, status: "ACTIVE", OR: [{ validUntil: null }, { validUntil: { gt: todayInMoscow() } }] } })) {
      throw new Error("Такой день и время уже есть в расписании группы.");
    }
    const group = await tx.trainingGroup.findFirstOrThrow({
      where: {
        id: input.groupId,
        schoolId: currentUser.schoolId,
        status: { not: "ARCHIVED" }
      },
      select: { id: true, branchId: true, mainCoachId: true }
    });

    const template = await tx.scheduleTemplate.create({
      data: {
        schoolId: currentUser.schoolId,
        groupId: group.id,
        branchId: group.branchId,
        coachId: group.mainCoachId,
        weekday: input.weekday,
        startTime: input.startTime,
        endTime: input.endTime,
        validFrom: todayInMoscow()
      },
      include: templateInclude
    });

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "SCHEDULE_TEMPLATE_CREATED",
        entityType: "ScheduleTemplate",
        entityId: template.id,
        newValue: serializeScheduleTemplate(template)
      },
      tx
    );

    return serializeScheduleTemplate(template);
  });
}

export async function deleteScheduleTemplate(currentUser: CurrentUser, templateId: string) {
  assertAdmin(currentUser);

  return getPrisma().$transaction(async (tx) => {
    const template = await tx.scheduleTemplate.findFirst({
      where: { id: templateId, schoolId: currentUser.schoolId },
      include: templateInclude
    });
    if (!template) throw new Error("Шаблон расписания не найден.");

    await tx.$queryRaw`SELECT id FROM groups WHERE id = ${template.group.id}::uuid FOR UPDATE`;
    if (await tx.lesson.count({ where: { schoolId: currentUser.schoolId, groupId: template.group.id, status: { not: "CANCELLED" }, lessonDate: { gte: todayInMoscow() } } })) {
      throw new Error("У группы уже сформированы занятия. Используйте «Изменить расписание с даты»: удаление шаблона отдельно оставит старые занятия и счета.");
    }

    await tx.scheduleTemplate.delete({ where: { id: template.id } });
    await writeAuditLog({
      schoolId: currentUser.schoolId,
      actorUserId: currentUser.id,
      action: "SCHEDULE_TEMPLATE_DELETED",
      entityType: "ScheduleTemplate",
      entityId: template.id,
      oldValue: serializeScheduleTemplate(template)
    }, tx);

    return { id: template.id };
  });
}

export async function listLessons(currentUser: CurrentUser) {
  const lessons = await getPrisma().lesson.findMany({
    where: { schoolId: currentUser.schoolId },
    include: lessonInclude,
    orderBy: [{ lessonDate: "asc" }, { startTime: "asc" }, { group: { name: "asc" } }]
  });

  return lessons.map(serializeLesson);
}

export async function listCoachLessons(currentUser: CurrentUser) {
  if (currentUser.role !== "COACH") {
    throw new Error("Доступно только тренеру.");
  }

  const coach = await getPrisma().coachProfile.findFirstOrThrow({
    where: {
      schoolId: currentUser.schoolId,
      userId: currentUser.id
    }
  });

  const lessons = await getPrisma().lesson.findMany({
    where: {
      schoolId: currentUser.schoolId,
      OR: [{ coachId: coach.id }, { substituteCoachId: coach.id }]
    },
    include: lessonInclude,
    orderBy: [{ lessonDate: "asc" }, { startTime: "asc" }]
  });

  return lessons.map(serializeLesson);
}

export async function createLesson(currentUser: CurrentUser, input: CreateLessonInput) {
  assertAdmin(currentUser);

  return getPrisma().$transaction(async (tx) => {
    const group = await tx.trainingGroup.findFirstOrThrow({
      where: {
        id: input.groupId,
        schoolId: currentUser.schoolId,
        status: { not: "ARCHIVED" }
      },
      select: { id: true, branchId: true, mainCoachId: true }
    });

    const coachId = input.coachId ?? group.mainCoachId;

    await ensureActiveCoach(tx, currentUser.schoolId, coachId);

    const lesson = await tx.lesson.create({
      data: {
        schoolId: currentUser.schoolId,
        groupId: group.id,
        branchId: group.branchId,
        coachId,
        lessonDate: input.lessonDate,
        startTime: input.startTime,
        endTime: input.endTime
      },
      include: lessonInclude
    });

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "LESSON_CREATED",
        entityType: "Lesson",
        entityId: lesson.id,
        newValue: serializeLesson(lesson)
      },
      tx
    );

    return serializeLesson(lesson);
  });
}

export async function generateLessonsForMonth(currentUser: CurrentUser, input: GenerateMonthInput) {
  assertAdmin(currentUser);

  const generation = await getPrisma().$transaction(async (tx) => {
    const templates = await findTemplatesForGeneration(tx, currentUser.schoolId, input.groupId);
    const candidates = buildLessonCandidates(templates, input.month);
    const { createdIds, duplicateKeys } = await createLessonsFromCandidates(tx, currentUser.schoolId, candidates);

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "LESSONS_GENERATED_FOR_MONTH",
        entityType: "Lesson",
        newValue: {
          month: input.month,
          groupId: input.groupId ?? null,
          templateCount: templates.length,
          candidatesCount: candidates.length,
          createdCount: createdIds.length,
          skippedDuplicateCount: duplicateKeys.length
        }
      },
      tx
    );

    return {
      month: input.month,
      templateCount: templates.length,
      candidatesCount: candidates.length,
      createdCount: createdIds.length,
      skippedDuplicateCount: duplicateKeys.length,
      duplicateKeys
    };
  }, { timeout: 20_000 });

  // This also repairs a month whose lessons were generated before billing was enabled.
  const billing = input.month <= dateToKey(todayInMoscow()).slice(0, 7)
    ? await ensureMonthlySubscriptionsForGroup(currentUser, input.month, input.groupId)
    : null;
  return { ...generation, billing };
}

export async function generateLessonsForAcademicYear(currentUser: CurrentUser, input: GenerateAcademicYearInput) {
  assertAdmin(currentUser);

  const generation = await getPrisma().$transaction(async (tx) => {
    const months = buildAcademicYearMonthKeys(input.academicYearStart);
    const templates = await findTemplatesForGeneration(tx, currentUser.schoolId, input.groupId);
    const candidates = buildAcademicYearLessonCandidates(templates, input.academicYearStart);
    const { createdIds, duplicateKeys } = await createLessonsFromCandidates(tx, currentUser.schoolId, candidates);
    const academicYear = formatAcademicYear(input.academicYearStart);

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "LESSONS_GENERATED_FOR_ACADEMIC_YEAR",
        entityType: "Lesson",
        newValue: {
          academicYear,
          academicYearStart: input.academicYearStart,
          months,
          groupId: input.groupId ?? null,
          templateCount: templates.length,
          candidatesCount: candidates.length,
          createdCount: createdIds.length,
          skippedDuplicateCount: duplicateKeys.length
        }
      },
      tx
    );

    return {
      academicYear,
      academicYearStart: input.academicYearStart,
      months,
      monthCount: months.length,
      templateCount: templates.length,
      candidatesCount: candidates.length,
      createdCount: createdIds.length,
      skippedDuplicateCount: duplicateKeys.length,
      duplicateKeys
    };
  });

  // Children may have been enrolled before the year's lessons existed.
  // Only the current month is billable; future months remain deferred.
  const currentMonth = dateToKey(todayInMoscow()).slice(0, 7);
  const billing = generation.months.includes(currentMonth)
    ? await ensureMonthlySubscriptionsForGroup(currentUser, currentMonth, input.groupId)
    : null;
  return { ...generation, billing };
}

async function findTemplatesForGeneration(tx: Prisma.TransactionClient, schoolId: string, groupId?: string | null) {
  await tx.$queryRaw`SELECT id FROM groups WHERE school_id = ${schoolId}::uuid AND (${groupId ?? null}::uuid IS NULL OR id = ${groupId ?? null}::uuid) ORDER BY id FOR UPDATE`;
  return tx.scheduleTemplate.findMany({
    where: {
      schoolId,
      status: "ACTIVE",
      group: { status: { not: "ARCHIVED" }, branch: { status: { not: "ARCHIVED" } } },
      ...(groupId ? { groupId } : {})
    },
    select: {
      id: true,
      groupId: true,
      branchId: true,
      coachId: true,
      weekday: true,
      startTime: true,
      endTime: true,
      validFrom: true,
      validUntil: true
    }
  });
}

async function createLessonsFromCandidates(
  tx: Prisma.TransactionClient,
  schoolId: string,
  candidates: LessonCandidate[]
): Promise<LessonGenerationResult> {
  const createdIds: string[] = [];
  const duplicateKeys: string[] = [];

  for (const candidate of candidates) {
    const duplicate = await tx.lesson.findFirst({
      where: {
        groupId: candidate.groupId,
        lessonDate: candidate.lessonDate,
        startTime: candidate.startTime
      },
      select: { id: true }
    });

    if (duplicate) {
      duplicateKeys.push(`${candidate.groupId}:${dateToKey(candidate.lessonDate)}:${candidate.startTime}`);
      continue;
    }

    const lesson = await tx.lesson.create({
      data: {
        schoolId,
        groupId: candidate.groupId,
        branchId: candidate.branchId,
        coachId: candidate.coachId,
        scheduleTemplateId: candidate.scheduleTemplateId,
        lessonDate: candidate.lessonDate,
        startTime: candidate.startTime,
        endTime: candidate.endTime
      },
      select: { id: true }
    });

    createdIds.push(lesson.id);
  }

  return { createdIds, duplicateKeys };
}

export async function moveLesson(currentUser: CurrentUser, lessonId: string, input: MoveLessonInput) {
  assertAdmin(currentUser);

  return getPrisma().$transaction(async (tx) => {
    const existing = await tx.lesson.findFirstOrThrow({
      where: {
        id: lessonId,
        schoolId: currentUser.schoolId
      },
      include: lessonInclude
    });

    const updated = await tx.lesson.update({
      where: { id: existing.id },
      data: {
        lessonDate: input.lessonDate,
        startTime: input.startTime,
        endTime: input.endTime,
        status: "MOVED",
        changeReason: input.reason,
        changeComment: input.comment
      },
      include: lessonInclude
    });

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "LESSON_MOVED",
        entityType: "Lesson",
        entityId: updated.id,
        oldValue: {
          lessonDate: dateToKey(existing.lessonDate),
          startTime: existing.startTime,
          endTime: existing.endTime,
          status: existing.status
        },
        newValue: {
          lessonDate: dateToKey(updated.lessonDate),
          startTime: updated.startTime,
          endTime: updated.endTime,
          status: updated.status,
          reason: updated.changeReason,
          comment: updated.changeComment
        },
        comment: input.comment
      },
      tx
    );

    return serializeLesson(updated);
  });
}

export async function cancelLesson(currentUser: CurrentUser, lessonId: string, input: CancelLessonInput) {
  assertAdmin(currentUser);

  // A concurrent repeat may hit PostgreSQL serialization failure while waiting
  // for the lesson lock. Retry the whole transaction against the committed status.
  for (let attempt = 0; ; attempt++) {
    try {
      return await cancelAndRecalculate(currentUser, lessonId, input);
    } catch (error) {
      const conflict = error instanceof Error && ("code" in error && error.code === "P2034" ||
        error.message.includes("40001") || error.message.includes("could not serialize access"));
      if (!conflict || attempt >= 2) throw error;
    }
  }
}

async function cancelAndRecalculate(currentUser: CurrentUser, lessonId: string, input: CancelLessonInput) {
  return getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM lessons WHERE id=${lessonId}::uuid AND school_id=${currentUser.schoolId}::uuid FOR UPDATE`;
    const existing = await tx.lesson.findFirstOrThrow({
      where: { id: lessonId, schoolId: currentUser.schoolId },
      include: { ...lessonInclude, _count: { select: { attendanceRecords: true, lessonBalanceTransactions: true } } }
    });
    const billing = { recalculated: 0, creditKopeks: 0, manual: [] as string[] };
    if (existing.status === "CANCELLED") return { ...serializeLesson(existing), billing };
    if (existing._count.attendanceRecords || existing._count.lessonBalanceTransactions || existing.status === "ATTENDANCE_COMPLETED") {
      throw new Error("По занятию уже есть отметки. Оформите исправление в табеле, чтобы учесть списания.");
    }
    const subscriptions = await tx.subscription.findMany({
      where: {
        schoolId: currentUser.schoolId, periodStart: { lte: existing.lessonDate }, periodEnd: { gte: existing.lessonDate },
        child: { status: { not: "ARCHIVED" } },
        OR: [{ lessonSnapshots: { some: { lessonId } } }, { groupId: existing.groupId, lessonSnapshots: { none: {} } }]
      },
      select: { id: true, childId: true, plannedLessonsCount: true, _count: { select: { lessonSnapshots: true } } },
      orderBy: [{ childId: "asc" }, { id: "asc" }]
    });
    const reason = `Отмена занятия ${dateToKey(existing.lessonDate)}: ${input.comment}`;
    const affected = [];
    for (const sub of subscriptions) {
      const before = await getRecalculationPreviewInTransaction(tx, currentUser, sub.id);
      if (!before.nextLessons.some(lesson => lesson.id === lessonId)) continue;
      affected.push({ sub, before });
    }

    const updated = await tx.lesson.update({
      where: { id: existing.id },
      data: {
        status: "CANCELLED",
        changeReason: input.reason,
        changeComment: input.comment
      },
      include: lessonInclude
    });

    for (const { sub, before } of affected) {
      const preview = await getRecalculationPreviewInTransaction(tx, currentUser, sub.id);
      const expected = before.nextLessons.filter(lesson => lesson.id !== lessonId);
      const remainingIds = new Set(preview.nextLessons.map(lesson => lesson.id));
      const isolated = before.previousLessonsCount === before.nextLessonsCount &&
        (!sub._count.lessonSnapshots || (sub._count.lessonSnapshots === sub.plannedLessonsCount && !before.lessonSnapshotChanged)) &&
        remainingIds.size === expected.length && expected.every(lesson => remainingIds.has(lesson.id));
      const safe = isolated && (preview.canApply || preview.canApplyPaid) && preview.invoiceUpdatedAt &&
        preview.nextLessonsCount === before.nextLessonsCount - 1 && preview.nextTotalKopeks <= preview.previousTotalKopeks;
      if (!safe) {
        const warning = isolated ? preview.blockReason ?? "Проверьте оплату." : "Состав абонемента расходится с расписанием.";
        billing.manual.push(preview.childName);
        await tx.task.create({ data: {
          schoolId: currentUser.schoolId, childId: sub.childId, groupId: existing.groupId,
          type: "BILLING_RECONCILIATION_REQUIRED", priority: "HIGH", assigneeUserId: currentUser.id,
          relatedEntityType: "LessonCancellation", relatedEntityId: existing.id,
          title: `Проверить перерасчёт после отмены: ${preview.childName}`,
          description: `${reason}. ${preview.invoiceNumber ?? preview.periodStart}. ${warning}`
        } });
        continue;
      }
      await applyRecalculationInTransaction(tx, currentUser, sub.id, {
        reason, paidDifferenceAction: "CREDIT",
        expectedLessonIds: expected.map(lesson => lesson.id),
        expectedSubscriptionUpdatedAt: preview.subscriptionUpdatedAt,
        expectedInvoiceUpdatedAt: preview.invoiceUpdatedAt!
      });
      billing.recalculated++;
      billing.creditKopeks += preview.additionalCreditKopeks;
    }

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "LESSON_CANCELLED",
        entityType: "Lesson",
        entityId: updated.id,
        oldValue: { status: existing.status },
        newValue: {
          billing,
          status: updated.status,
          reason: updated.changeReason,
          comment: updated.changeComment
        },
        comment: input.comment
      },
      tx
    );

    return { ...serializeLesson(updated), billing };
  }, { isolationLevel: "Serializable", timeout: 30000 });
}

export async function substituteLesson(currentUser: CurrentUser, lessonId: string, input: SubstituteLessonInput) {
  assertAdmin(currentUser);

  return getPrisma().$transaction(async (tx) => {
    const existing = await tx.lesson.findFirstOrThrow({
      where: {
        id: lessonId,
        schoolId: currentUser.schoolId
      },
      include: lessonInclude
    });

    const substituteCoach = await ensureActiveCoach(tx, currentUser.schoolId, input.substituteCoachId);

    const updated = await tx.lesson.update({
      where: { id: existing.id },
      data: {
        substituteCoachId: substituteCoach.id
      },
      include: lessonInclude
    });

    await tx.task.create({
      data: {
        schoolId: currentUser.schoolId,
        type: "COACH_SUBSTITUTION_ASSIGNED",
        priority: "MEDIUM",
        assigneeUserId: substituteCoach.userId,
        relatedEntityType: "Lesson",
        relatedEntityId: updated.id,
        title: `Назначена замена: ${updated.group.name}`,
        description: `${dateToKey(updated.lessonDate)} ${updated.startTime}-${updated.endTime}`
      }
    });

    await writeAuditLog(
      {
        schoolId: currentUser.schoolId,
        actorUserId: currentUser.id,
        action: "LESSON_SUBSTITUTE_ASSIGNED",
        entityType: "Lesson",
        entityId: updated.id,
        oldValue: {
          substituteCoachId: existing.substituteCoach?.id ?? null,
          substituteCoachName: existing.substituteCoach?.user.displayName ?? null
        },
        newValue: {
          substituteCoachId: updated.substituteCoach?.id ?? null,
          substituteCoachName: updated.substituteCoach?.user.displayName ?? null
        }
      },
      tx
    );

    return serializeLesson(updated);
  });
}

function assertAdmin(currentUser: CurrentUser) {
  if (!hasRole(currentUser, ADMIN_ROLES)) {
    throw new Error("Недостаточно прав для управления расписанием.");
  }
}

async function ensureActiveCoach(
  tx: Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0],
  schoolId: string,
  coachId: string
) {
  return tx.coachProfile.findFirstOrThrow({
    where: {
      id: coachId,
      schoolId,
      user: {
        role: "COACH",
        status: "ACTIVE"
      }
    },
    select: {
      id: true,
      userId: true
    }
  });
}
