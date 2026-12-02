import { randomBytes } from "node:crypto";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { writeAuditLog } from "@/server/audit/audit-service";
import { requestBenefit } from "@/server/parents/benefit-service";
import { readBenefitEvidence } from "@/server/parents/benefit-evidence";
import { registrationSchema, signupParent } from "./fdoc-full-cycle-test";
import { activeBookingGroup, assertBookingOpen, contextFor, type JourneyMode } from "./journey-context";
import { enrollmentInviteId, enrollmentInviteToken, assertWalkInReady } from "./enrollment-invite-rules";
import { ensureWalkInInvite } from "./enrollment-reservations";
import { lessonStartsAt, reservationDeadline } from "./test-journey-rules";
import { createConfirmedEnrollment, enrollmentLessons, enrollmentScheduleInput, resolveEnrollmentStart } from "./confirmed-enrollment";
import { dateToKey } from "@/server/schedule/generation";
import { attachWalkInBilling } from "./walk-in-billing";

export function enrollmentMode(): JourneyMode {
  return process.env.FDOC_ENVIRONMENT === "PRODUCTION" ? "PRODUCTION" : "TEST";
}

const inviteInclude = { trial: { include: { lesson: true, group: { include: { branch: true } }, testJourney: true, signingPackage: true, convertedChild: { select: { status: true } } } } } as const;

function assertStaff(user: CurrentUser) {
  if (!["ADMIN", "SUPER_ADMIN", "COACH"].includes(user.role)) throw new Error("Недостаточно прав.");
}

export async function getWalkInEnrollmentDates(user: CurrentUser, trialId: string) {
  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN") throw new Error("График подтверждает администратор.");
  const prisma = getPrisma();
  const trial = await prisma.trialParticipant.findFirstOrThrow({
    where: { id: trialId, schoolId: user.schoolId, status: "WANTS_TO_CONTINUE", trialAttended: true },
    include: { lesson: true, testJourney: true, enrollmentInvite: true, signingPackage: true }
  });
  assertWalkInCanBePrepared(trial);
  return { trialDate: dateToKey(trial.lesson.lessonDate), dates: [...new Set((await enrollmentLessons(prisma, trial)).map(lesson => dateToKey(lesson.lessonDate)))] };
}

function assertWalkInCanBePrepared(trial: Parameters<typeof assertWalkInReady>[0] & {
  testJourney: { invoiceId: string | null } | null;
  enrollmentInvite: { claimedAt: Date | null } | null;
}) {
  if (trial.enrollmentInvite?.claimedAt && trial.testJourney && !trial.testJourney.invoiceId && !trial.signingPackage &&
      trial.status === "WANTS_TO_CONTINUE" && trial.trialAttended) return;
  assertWalkInReady(trial);
}

export async function issueEnrollmentInvite(user: CurrentUser, trialId: string, rawSchedule?: unknown) {
  assertStaff(user);
  const schedule = rawSchedule === undefined ? null : enrollmentScheduleInput.parse(rawSchedule);
  if (schedule && user.role === "COACH") throw new Error("График подтверждает администратор.");
  const mode = enrollmentMode(); assertBookingOpen(mode);
  const { schoolId, groupId } = await contextFor(mode);
  if (schoolId !== user.schoolId) throw new Error("Пробник недоступен.");
  return getPrisma().$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM trial_participants WHERE id = ${trialId}::uuid FOR UPDATE`;
    const trial = await tx.trialParticipant.findFirstOrThrow({
      where: { id: trialId, schoolId, ...(groupId ? { groupId } : {}) },
      include: { lesson: { include: { coach: { select: { userId: true } }, substituteCoach: { select: { userId: true } } } },
        convertedChild: { select: { status: true } }, enrollmentInvite: true, testJourney: true, signingPackage: true }
    });
    if (user.role === "COACH" && trial.lesson.coach.userId !== user.id && trial.lesson.substituteCoach?.userId !== user.id) throw new Error("Пробник недоступен этому тренеру.");
    if (trial.testJourney?.billingConfirmedAt && trial.enrollmentInvite) {
      if (trial.convertedChild?.status !== "ACTIVE") throw new Error("Зачисление закрыто. Обратитесь к администратору.");
      if (schedule && ((trial.testJourney.attendanceWeekday ?? 0) !== schedule.weekday ||
          !trial.testJourney.firstPaidLessonDate || dateToKey(trial.testJourney.firstPaidLessonDate) !== schedule.expectedFirstDate)) {
        throw new Error("По этому графику уже выставлен счёт. Проверьте согласованные условия в карточке.");
      }
      const invite = !trial.enrollmentInvite.claimedAt && trial.enrollmentInvite.expiresAt <= new Date()
        ? await tx.trialEnrollmentInvite.update({ where: { id: trial.enrollmentInvite.id }, data: { expiresAt: reservationDeadline(new Date()) } })
        : trial.enrollmentInvite;
      return inviteResult(invite, trial.testJourney.firstPaidLessonDate);
    }
    assertWalkInCanBePrepared(trial);
    if (!schedule) throw new Error("Сначала администратор должен подтвердить график и дату старта.");
    if (trial.lesson.status === "CANCELLED" || lessonStartsAt(trial.lesson) > new Date()) throw new Error("Проверьте фактическое пробное занятие.");

    await tx.$queryRaw`SELECT id FROM groups WHERE id = ${trial.groupId}::uuid FOR UPDATE`;
    const group = await tx.trainingGroup.findFirstOrThrow({ where: { id: trial.groupId, schoolId, ...activeBookingGroup }, select: { capacityLimit: true } });
    const invite = trial.enrollmentInvite?.claimedAt ? trial.enrollmentInvite : await ensureWalkInInvite(tx, trial.id, trial.groupId);
    if (invite.claimedAt) {
      const now = new Date();
      const [active, reserved, invited] = await Promise.all([
        tx.child.count({ where: { currentGroupId: trial.groupId, status: "ACTIVE" } }),
        tx.trialTestJourney.count({ where: { id: { not: trial.testJourney?.id }, paidAt: null, reserveExpiresAt: { gt: now }, trial: { groupId: trial.groupId } } }),
        tx.trialEnrollmentInvite.count({ where: { claimedAt: null, expiresAt: { gt: now }, trial: { groupId: trial.groupId, status: "WANTS_TO_CONTINUE" } } })
      ]);
      if (active + reserved + invited >= group.capacityLimit) throw new Error("В группе нет свободного места для зачисления.");
    }
    const start = await resolveEnrollmentStart(tx, trial, schedule);
    let childId = trial.convertedChildId;
    if (!childId) {
      if (!trial.childName) throw new Error("Укажите имя ребёнка в карточке пробного.");
      // The child's invoices need an owner before a parent account exists. This archived record has no login or contact data.
      const draftParent = await tx.parent.create({ data: { schoolId, fullName: "Родитель оформляет кабинет", archivedAt: new Date() } });
      const child = await tx.child.create({ data: { schoolId, fullName: trial.childName, parentId: draftParent.id, status: "TRIAL" } });
      childId = child.id;
      await tx.trialParticipant.update({ where: { id: trial.id }, data: { convertedChildId: childId } });
    }
    await tx.$queryRaw`SELECT id FROM children WHERE id = ${childId}::uuid FOR UPDATE`;
    const journey = trial.testJourney ?? await tx.trialTestJourney.create({
      data: { schoolId, trialId: trial.id, mode, tokenHash: randomBytes(32).toString("hex") }
    });
    const invoiceId = await createConfirmedEnrollment(tx, user, { ...trial, convertedChildId: childId }, journey, start);
    await writeAuditLog({ schoolId, actorUserId: user.id, action: "TRIAL_PAID_START_CONFIRMED", entityType: "TrialParticipant", entityId: trial.id,
      newValue: { inviteId: invite.id, invoiceId, firstPaidLessonDate: dateToKey(start.firstPaidDate), weekday: start.weekday } }, tx);
    return inviteResult(invite, start.firstPaidDate);
  }, { timeout: 20_000 });
}

function inviteResult(invite: { id: string; expiresAt: Date }, firstPaidDate: Date | null) {
  return { path: `/join/after-trial?invite=${enrollmentInviteToken(invite.id)}`, expiresAt: invite.expiresAt.toISOString(),
    firstPaidDate: firstPaidDate ? dateToKey(firstPaidDate) : null };
}

async function findInvite(token: string) {
  const mode = enrollmentMode(); assertBookingOpen(mode);
  const { schoolId, groupId } = await contextFor(mode);
  const invite = await getPrisma().trialEnrollmentInvite.findFirst({ where: { id: enrollmentInviteId(token), trial: { schoolId, ...(groupId ? { groupId } : {}) } }, include: inviteInclude });
  if (!invite) throw new Error("Ссылка для регистрации недействительна.");
  if (!invite.claimedAt) {
    if (invite.expiresAt <= new Date()) throw new Error("Срок ссылки истёк. Попросите тренера или администратора обновить её.");
    if (!invite.trial.testJourney?.billingConfirmedAt) {
      assertWalkInReady(invite.trial);
      throw new Error("Администратор ещё готовит график и дату старта. Попросите его подтвердить условия.");
    }
    if (invite.trial.convertedChild?.status !== "ACTIVE" || invite.trial.lesson.status === "CANCELLED" || invite.trial.group.status !== "ACTIVE" || invite.trial.group.branch.status !== "ACTIVE") throw new Error("Запись в эту группу закрыта. Обратитесь к администратору.");
  }
  return { invite, mode, schoolId };
}

export async function previewEnrollmentInvite(token: string, user: CurrentUser | null) {
  const { invite, mode, schoolId } = await findInvite(token);
  if (invite.claimedAt) {
    const account = user?.role === "PARENT" && user.schoolId === schoolId ? await getPrisma().parentAccount.findFirst({ where: { schoolId, userId: user.id, parentId: invite.claimedParentId!, status: "ACTIVE" } }) : null;
    if (!account) return { mode, claimed: true as const };
    return { mode, claimed: true as const, journeyId: invite.trial.testJourney?.id };
  }
  const journey = invite.trial.testJourney!;
  const invoice = journey.invoiceId ? await getPrisma().invoice.findFirst({ where: { id: journey.invoiceId, schoolId }, select: { amountKopeks: true } }) : null;
  return { mode, claimed: false as const, firstPaidDate: journey.firstPaidLessonDate ? dateToKey(journey.firstPaidLessonDate) : null, weekday: journey.attendanceWeekday, amountKopeks: invoice?.amountKopeks ?? null, childName: invite.trial.childName ?? "", trialDate: invite.trial.lesson.lessonDate.toISOString().slice(0, 10), trialTime: invite.trial.lesson.startTime, group: invite.trial.group.name, address: invite.trial.group.address ?? invite.trial.group.branch.address ?? "", branch: invite.trial.group.branch.name, expiresAt: invite.expiresAt.toISOString() };
}

export async function signupAfterTrial(token: string, raw: unknown) {
  const { invite, mode } = await findInvite(token);
  if (invite.claimedAt) throw new Error("Ссылка уже использована. Войдите в кабинет родителя.");
  const context = await contextFor(mode);
  return signupParent(mode === "TEST" ? { ...(typeof raw === "object" && raw ? raw : {}), accessCode: context.accessCode } : raw, mode);
}

export async function claimEnrollmentInvite(token: string, raw: unknown, user: CurrentUser, file?: File) {
  const { invite, mode, schoolId } = await findInvite(token);
  if (user.role !== "PARENT" || user.schoolId !== schoolId) throw new Error("Войдите в кабинет родителя.");
  const input = registrationSchema.omit({ lessonId: true }).parse(raw);
  const birthDate = new Date(`${input.childBirthDate}T00:00:00.000Z`);
  const now = new Date();
  if (birthDate > now || birthDate.getUTCFullYear() < now.getUTCFullYear() - 18) throw new Error("Проверьте дату рождения ребёнка.");
  if (file && !input.benefitCategory) throw new Error("Выберите категорию льготы для документа.");
  const evidence = file ? await readBenefitEvidence(file) : undefined;
  return getPrisma().$transaction(async tx => {
    // Same lock order as status updates/conversion; one claimant and one journey per trial.
    await tx.$queryRaw`SELECT "id" FROM "trial_participants" WHERE "id" = ${invite.trialId}::uuid FOR UPDATE`;
    const current = await tx.trialEnrollmentInvite.findUniqueOrThrow({ where: { id: invite.id }, include: inviteInclude });
    let account = await tx.parentAccount.findFirstOrThrow({ where: { schoolId, userId: user.id, status: "ACTIVE", parent: { archivedAt: null } }, include: { parent: true } });
    if (current.claimedAt) {
      if (current.claimedParentId !== account.parentId || !current.trial.testJourney) throw new Error("Ссылка уже использована другим родителем.");
      return { token: current.trial.testJourney.id, mode };
    }
    if (!current.trial.testJourney?.billingConfirmedAt || !current.trial.convertedChildId || current.trial.status !== "CONVERTED_TO_ACTIVE") {
      throw new Error("Администратор ещё готовит условия зачисления.");
    }
    const journey = current.trial.testJourney;
    const childId = current.trial.convertedChildId;
    if (current.expiresAt <= new Date()) throw new Error("Срок ссылки истёк. Обратитесь к администратору.");
    await tx.$queryRaw`SELECT id FROM children WHERE id = ${childId}::uuid FOR UPDATE`;
    const child = await tx.child.findFirstOrThrow({
      where: { id: childId, schoolId, status: "ACTIVE", currentGroupId: current.trial.groupId, parent: { archivedAt: { not: null }, account: null } },
      select: { id: true, parentId: true }
    });
    await tx.$queryRaw`SELECT id FROM parents WHERE id = ${account.parentId}::uuid FOR UPDATE`;
    account = await tx.parentAccount.findFirstOrThrow({ where: { schoolId, userId: user.id, parentId: account.parentId, status: "ACTIVE", parent: { archivedAt: null } }, include: { parent: true } });
    if (account.parent.fullName && account.parent.fullName.trim().toLocaleLowerCase("ru") !== input.parentName.toLocaleLowerCase("ru")) throw new Error("Используйте имя и фамилию своего кабинета.");
    const existingChild = await tx.child.findFirst({ where: { schoolId, parentId: account.parentId, fullName: input.childName, birthDate, status: { not: "ARCHIVED" } } });
    if (existingChild) throw new Error("Карточка этого ребёнка уже есть. Попросите администратора связать записи.");
    const parent = await tx.parent.update({ where: { id: account.parentId }, data: { fullName: input.parentName, vkProfileUrl: input.parentVkUrl || account.parent.vkProfileUrl } });
    await requestBenefit(tx, user, parent.id, input.benefitCategory, evidence);
    await attachWalkInBilling(tx, user, childId, child.parentId!, parent.id);
    await tx.user.update({ where: { id: account.userId }, data: { displayName: input.parentName } });
    await tx.child.update({ where: { id: childId }, data: { parentId: parent.id, fullName: input.childName, birthDate } });
    await tx.trialParticipant.update({ where: { id: current.trialId }, data: { childName: input.childName, parentName: input.parentName, parentPhone: parent.phone, parentVkUrl: parent.vkProfileUrl } });
    await tx.trialTestJourney.update({ where: { id: journey.id }, data: { childBirthDate: birthDate } });
    await tx.trialEnrollmentInvite.update({ where: { id: current.id }, data: { claimedAt: new Date(), claimedParentId: parent.id } });
    await writeAuditLog({ schoolId, actorUserId: user.id, action: "TRIAL_ENROLLMENT_INVITE_CLAIMED", entityType: "TrialParticipant", entityId: current.trialId, newValue: { inviteId: current.id, parentId: parent.id, childId, journeyId: journey.id } }, tx);
    return { token: journey.id, mode };
  }, { timeout: 15_000 });
}
