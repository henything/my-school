import { z } from "zod";
import type { Prisma, TrialParticipant } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { datesForEnrollmentSchedule } from "@/lib/enrollment-start-date";
import { dateToKey } from "@/server/schedule/generation";
import { convertTrial } from "./trial-service";

type TrialSchedule = { schoolId: string; groupId: string; lesson: { lessonDate: Date } };
export const enrollmentScheduleInput = z.object({
  weekday: z.number().int().min(0).max(7),
  startDate: z.iso.date().nullable(),
  expectedFirstDate: z.iso.date()
});

export function enrollmentLessons(tx: Prisma.TransactionClient, trial: TrialSchedule) {
  // The actual schedule, including past lessons, is also the source of invoice snapshots.
  return tx.lesson.findMany({
    where: { schoolId: trial.schoolId, groupId: trial.groupId, lessonDate: { gt: trial.lesson.lessonDate }, status: { not: "CANCELLED" } },
    select: { lessonDate: true },
    orderBy: { lessonDate: "asc" }
  });
}

export async function resolveEnrollmentStart(tx: Prisma.TransactionClient, trial: TrialSchedule, input: z.infer<typeof enrollmentScheduleInput>) {
  const trialDate = dateToKey(trial.lesson.lessonDate);
  if (input.startDate && input.startDate < trialDate) throw new Error("Укажите дату не раньше пробного занятия.");
  const dates = (await enrollmentLessons(tx, trial)).map(lesson => dateToKey(lesson.lessonDate));
  const scheduled = datesForEnrollmentSchedule(dates, input.weekday);
  const firstDate = scheduled.find(date => !input.startDate || date >= input.startDate);
  if (!firstDate) throw new Error("По выбранному графику пока нет занятий. Обратитесь к администратору.");
  if (firstDate !== input.expectedFirstDate) throw new Error("Расписание изменилось. Обновите заявку и проверьте дату старта.");
  return { weekday: input.weekday || null, firstPaidDate: new Date(firstDate) };
}

export async function createConfirmedEnrollment(
  tx: Prisma.TransactionClient,
  admin: CurrentUser,
  trial: Pick<TrialParticipant, "id" | "schoolId" | "groupId" | "convertedChildId" | "childName" | "parentName" | "parentPhone">,
  journey: { id: string },
  start: { weekday: number | null; firstPaidDate: Date }
) {
  const { weekday, firstPaidDate } = start;
  const now = new Date();
  await tx.trialTestJourney.update({ where: { id: journey.id }, data: {
    attendanceWeekday: weekday, scheduleChosenAt: now, billingConfirmedAt: now,
    firstPaidLessonDate: firstPaidDate, reserveExpiresAt: null
  } });
  const { childId } = await convertTrial(admin, trial.id, {
    existingChildId: trial.convertedChildId, existingParentId: null,
    childFullName: trial.childName, parentName: trial.parentName, parentPhone: trial.parentPhone,
    parentVkUrl: null, currentGroupId: trial.groupId, adminComment: null,
    attendanceWeekday: weekday, attendancePlanStartDate: weekday ? firstPaidDate : null,
    firstPaidLessonDate: firstPaidDate
  }, { initialChildStatus: "ACTIVE", confirmedEnrollment: true, tx });
  const invoice = await tx.invoice.findFirstOrThrow({
    where: { schoolId: trial.schoolId, childId, periodStart: firstPaidDate, status: { not: "CANCELLED" } },
    select: { id: true }
  });
  await tx.trialTestJourney.update({ where: { id: journey.id }, data: { invoiceId: invoice.id } });
  return invoice.id;
}
