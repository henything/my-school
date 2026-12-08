import { readFile } from "node:fs/promises";
import { runTaskChecks } from "@/server/tasks/task-service";
import { ensureWalkInInvite } from "./enrollment-reservations";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createParentInvoicePayment, handleYooKassaWebhook } from "@/server/payments/payment-service";
import { reconcileProductionJourney } from "./reconcile-production-journey";
import { getSignedTrialDocument } from "./trial-signing-service";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPrisma } from "@/server/db/prisma";
import { ensureMonthlySubscriptionsForGroup, markInvoicePaidManually, runAdmissionStatusCheck } from "@/server/billing/billing-service";
import { claimEnrollmentInvite, issueEnrollmentInvite, previewEnrollmentInvite } from "./enrollment-invite";
import { registerTestJourney, confirmParentEnrollment, finalizeSignedTestJourneyByTrialId, simulateTestPayment, startTestSigning } from "./fdoc-full-cycle-test";

const date = (key: string) => new Date(key + "T00:00:00Z");
describe.skipIf(!process.env.SBP_TEST_DATABASE_URL)("confirmed self-enrollment with PostgreSQL", () => {
  const db = getPrisma;
  beforeAll(() => {
    const url = new URL(process.env.SBP_TEST_DATABASE_URL!);
    if (!url.pathname.startsWith("/azbuka_sbp_test_")) throw new Error("Use disposable database runner.");
    vi.stubEnv("DATABASE_URL", url.toString());
    vi.stubEnv("FDOC_FULL_CYCLE_TEST_ENABLED", "true");
    vi.stubEnv("FDOC_ENVIRONMENT", "DEMO");
    vi.stubEnv("FDOC_BASE_URL", "https://demo.fdoc.ru");
    vi.stubEnv("APP_BASE_URL", "https://test.195.133.56.68.sslip.io");
    vi.stubEnv("FDOC_TEST_SIGNUP_CODE", "test-only");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
  });
  afterAll(async () => { vi.useRealTimers(); await db().$disconnect(); vi.unstubAllEnvs(); });

  async function fixture() {
    const school = await db().school.create({ data: { name: "Проверка зачисления", slug: randomUUID() } });
    vi.stubEnv("FDOC_TEST_SCHOOL_ID", school.id);
    const schoolId = school.id;
    const admin = await db().user.create({ data: { schoolId, login: "admin", displayName: "Администратор", role: "ADMIN", status: "ACTIVE", passwordHash: "unused" } });
    const user = await db().user.create({ data: { schoolId, login: "parent", displayName: "Родитель", role: "PARENT", status: "ACTIVE", passwordHash: "unused" } });
    const coach = await db().coachProfile.create({ data: { schoolId, userId: admin.id } });
    const branch = await db().branch.create({ data: { schoolId, name: "Филиал" } });
    const group = await db().trainingGroup.create({ data: { schoolId, branchId: branch.id, mainCoachId: coach.id, name: "Группа" } });
    const parent = await db().parent.create({ data: { schoolId, fullName: "Тестовый Родитель", phone: "+79990000001" } });
    await db().parentAccount.create({ data: { schoolId, parentId: parent.id, userId: user.id, status: "ACTIVE" } });
    const child = await db().child.create({ data: { schoolId, parentId: parent.id, fullName: "Тестовый Ребёнок", status: "TRIAL" } });
    const lessons = await Promise.all(["2026-11-17", "2026-11-19", "2026-11-24", "2026-11-26", "2026-12-01", "2026-12-03"].map(key =>
      db().lesson.create({ data: { schoolId, branchId: branch.id, groupId: group.id, coachId: coach.id, lessonDate: date(key), startTime: "16:00", endTime: "17:00" } })
    ));
    return { schoolId, admin, user, parent, child, coach, group, lessons };
  }

  it("books a future trial above legacy capacity, keeps duplicate and inactive-group guards", async () => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    const { schoolId, user, parent, coach, group, lessons } = await fixture();
    await db().trainingGroup.update({ where: { id: group.id }, data: { capacityLimit: 1 } });
    await db().child.createMany({ data: Array.from({ length: 2 }, (_, index) => ({ schoolId, parentId: parent.id, fullName: `Действующий ребёнок ${index}`, status: "ACTIVE" as const, currentGroupId: group.id })) });
    await db().trialParticipant.create({ data: { schoolId, lessonId: lessons[5].id, groupId: group.id, coachId: coach.id, status: "TRIAL_BOOKED", childName: "Уже записан" } });
    const input = { lessonId: lessons[5].id, parentName: parent.fullName!, childName: "Новый ребёнок", childBirthDate: "2021-01-01" };
    const booked = await registerTestJourney(input, user);
    expect(await db().trialTestJourney.findUnique({ where: { id: booked.token }, include: { trial: true } })).toMatchObject({ trial: { groupId: group.id, childName: input.childName } });
    await expect(registerTestJourney(input, user)).rejects.toThrow("уже записан");
    await db().trainingGroup.update({ where: { id: group.id }, data: { status: "INACTIVE" } });
    await expect(registerTestJourney({ ...input, childName: "Другой новый ребёнок" }, user)).rejects.toThrow();
  });

  it("enrolls and issues walk-in invitations beyond the legacy limit without overflow tasks", async () => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    const { schoolId, admin, user, parent, child, coach, group, lessons } = await fixture();
    await db().trainingGroup.update({ where: { id: group.id }, data: { capacityLimit: 1 } });
    await db().child.createMany({ data: Array.from({ length: 2 }, (_, index) => ({ schoolId, parentId: parent.id, fullName: `Уже занимается ${index}`, status: "ACTIVE" as const, currentGroupId: group.id })) });
    const trial = await db().trialParticipant.create({ data: { schoolId, lessonId: lessons[0].id, groupId: group.id, coachId: coach.id, convertedChildId: child.id, status: "WANTS_TO_CONTINUE", trialAttended: true, childName: child.fullName, parentName: parent.fullName, parentPhone: parent.phone } });
    const journey = await db().trialTestJourney.create({ data: { schoolId, trialId: trial.id, childBirthDate: date("2021-01-01"), tokenHash: randomUUID() } });
    await confirmParentEnrollment(journey.id, user, { weekday: 0, startDate: "2026-11-17", expectedFirstDate: "2026-11-19" }, "TEST");
    expect(await db().child.count({ where: { currentGroupId: group.id, status: "ACTIVE" } })).toBe(3);
    const walkIn = await db().trialParticipant.create({ data: { schoolId, lessonId: lessons[0].id, groupId: group.id, coachId: coach.id, status: "WANTS_TO_CONTINUE", trialAttended: true, childName: "Следующий ребёнок" } });
    const invite = await db().$transaction(tx => ensureWalkInInvite(tx, walkIn.id, group.id));
    expect(invite.trialId).toBe(walkIn.id);
    await issueEnrollmentInvite(admin, walkIn.id, { weekday: 0, startDate: "2026-11-17", expectedFirstDate: "2026-11-19" });
    await runTaskChecks(admin);
    expect(await db().task.count({ where: { schoolId, type: "GROUP_OVER_CAPACITY" } })).toBe(0);
  });

  it("closes only open legacy overflow tasks, preserving historical records", async () => {
    const { schoolId, group } = await fixture();
    const tasks = await Promise.all((["OPEN", "IN_PROGRESS", "CLOSED", "CANCELLED"] as const).map(status => db().task.create({ data: { schoolId, groupId: group.id, type: "GROUP_OVER_CAPACITY", priority: "HIGH", title: "Старое переполнение", status, closedComment: status === "CLOSED" ? "Прежнее решение" : null } })));
    const other = await db().task.create({ data: { schoolId, type: "MANUAL_TASK", priority: "LOW", title: "Другая задача" } });
    const migration = await readFile(new URL("../../../prisma/migrations/20261208000000_remove_group_capacity_tasks/migration.sql", import.meta.url), "utf8");
    await db().$executeRawUnsafe(migration);
    const rows = await db().task.findMany({ where: { id: { in: tasks.map(t => t.id) } } });
    expect(rows.find(t => t.id === tasks[0].id)).toMatchObject({ status: "CLOSED", closedComment: "Лимит мест в группах отменён." });
    expect(rows.find(t => t.id === tasks[1].id)?.closedAt).not.toBeNull();
    expect(rows.find(t => t.id === tasks[2].id)?.closedComment).toBe("Прежнее решение");
    expect(rows.find(t => t.id === tasks[3].id)?.status).toBe("CANCELLED");
    expect((await db().task.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("OPEN");
  });

  it("creates distinct held monthly invoices, enrolls before payment, and opens both once on signature", async () => {
    const { schoolId, admin, user, parent, child, coach, group, lessons } = await fixture();
    const trial = await db().trialParticipant.create({ data: {
      schoolId, lessonId: lessons[0].id, groupId: group.id, coachId: coach.id, convertedChildId: child.id,
      status: "WANTS_TO_CONTINUE", trialAttended: true, childName: child.fullName, parentName: parent.fullName, parentPhone: parent.phone
    } });
    const journey = await db().trialTestJourney.create({ data: { schoolId, trialId: trial.id, childBirthDate: date("2021-01-01"), tokenHash: randomUUID() } });

    await expect(confirmParentEnrollment(journey.id, user, { weekday: 0, startDate: null, expectedFirstDate: "2026-11-24" }, "TEST")).rejects.toThrow("Расписание изменилось");
    expect(await db().invoice.count({ where: { childId: child.id } })).toBe(0);
    const input = { weekday: 0, startDate: "2026-11-17", expectedFirstDate: "2026-11-19" };
    const [confirmed] = await Promise.all([confirmParentEnrollment(journey.id, user, input, "TEST"), confirmParentEnrollment(journey.id, user, input, "TEST")]);
    expect(confirmed.invoice).toMatchObject({ amountKopeks: 135000, paidDates: ["2026-11-19", "2026-11-24", "2026-11-26"] });
    await expect(markInvoicePaidManually(admin, confirmed.invoice!.id, { comment: "Проверка" })).rejects.toThrow("после подписания");
    expect(await db().child.findUnique({ where: { id: child.id } })).toMatchObject({ status: "ACTIVE", currentGroupId: group.id, cachedLessonBalance: 5 });
    expect(await ensureMonthlySubscriptionsForGroup(admin, "2026-12", group.id)).toMatchObject({ createdCount: 0, existingCount: 1 });
    const invoices = () => db().invoice.findMany({ where: { childId: child.id }, orderBy: { periodStart: "asc" } });
    expect((await invoices()).map(invoice => [invoice.amountKopeks, invoice.awaitingTrialSignature])).toEqual([[135000, true], [90000, true]]);

    await db().trialSigningPackage.create({ data: { schoolId, trialId: trial.id, status: "SIGNED" } });
    await Promise.all([finalizeSignedTestJourneyByTrialId(trial.id), finalizeSignedTestJourneyByTrialId(trial.id)]);
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
    await finalizeSignedTestJourneyByTrialId(trial.id);
    expect((await invoices()).map(invoice => [invoice.amountKopeks, invoice.awaitingTrialSignature, invoice.paymentDeadlineAt?.toISOString()]))
      .toEqual([[135000, false, "2026-12-04T12:00:00.000Z"], [90000, false, "2026-12-04T12:00:00.000Z"]]);
    await simulateTestPayment(journey.id, user);
    expect((await invoices()).map(invoice => [invoice.status, invoice.amountKopeks])).toEqual([["PAID", 135000], ["ISSUED", 90000]]);
    expect(await db().billingAdjustment.count({ where: { childId: child.id } })).toBe(0);
    expect(await db().childGroupMembership.findFirst({ where: { childId: child.id } })).toMatchObject({ startDate: date("2026-11-19") });
  });
  it("creates staff enrollment and bills before signup, renews the link, and attaches unchanged invoice IDs to the parent's account", async () => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    const { schoolId, admin, user, parent, coach, group, lessons } = await fixture();
    const trial = await db().trialParticipant.create({ data: {
      schoolId, lessonId: lessons[0].id, groupId: group.id, coachId: coach.id,
      status: "WANTS_TO_CONTINUE", trialAttended: true, childName: "Ребёнок по приглашению"
    } });
    const first = await issueEnrollmentInvite(admin, trial.id, { weekday: 0, startDate: "2026-11-20", expectedFirstDate: "2026-11-24" });
    const token = new URL(first.path, "http://localhost").searchParams.get("invite")!;
    expect(await previewEnrollmentInvite(token, null)).toMatchObject({ firstPaidDate: "2026-11-24", amountKopeks: 90000 });
    const enrolled = await db().trialParticipant.findUniqueOrThrow({ where: { id: trial.id } });
    const childId = enrolled.convertedChildId!;
    const invoices = () => db().invoice.findMany({ where: { childId }, orderBy: { periodStart: "asc" } });
    const before = await invoices();
    expect(before.map(i => [i.amountKopeks, i.awaitingTrialSignature])).toEqual([[90000, true], [90000, true]]);
    expect(before[0]?.parentId).not.toBe(parent.id);
    expect(await db().childGroupMembership.findFirst({ where: { childId } })).toMatchObject({ startDate: date("2026-11-24") });

    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    await expect(previewEnrollmentInvite(token, null)).rejects.toThrow("истёк");
    const renewed = await issueEnrollmentInvite(admin, trial.id);
    expect(renewed).toMatchObject({ path: first.path, firstPaidDate: first.firstPaidDate });
    expect(renewed.expiresAt).not.toBe(first.expiresAt);
    expect(await invoices()).toEqual(before);

    // An approved family benefit applies before the held invoices become payable.
    await db().parent.update({ where: { id: parent.id }, data: { benefitStatus: "APPROVED", benefitCategory: "LARGE_FAMILY" } });
    const form = { parentName: parent.fullName, childName: enrolled.childName, childBirthDate: "2021-01-01" };
    const [claimed, repeat] = await Promise.all([claimEnrollmentInvite(token, form, user), claimEnrollmentInvite(token, form, user)]);
    expect(repeat).toEqual(claimed);
    expect((await invoices()).map(i => [i.id, i.parentId, i.amountKopeks, i.awaitingTrialSignature]))
      .toEqual(before.map(i => [i.id, parent.id, 81000, true]));
    expect(await db().child.findUnique({ where: { id: childId } })).toMatchObject({ parentId: parent.id, status: "ACTIVE" });
    expect(await previewEnrollmentInvite(token, null)).toEqual({ mode: "TEST", claimed: true });
    expect(await previewEnrollmentInvite(token, user)).toEqual({ mode: "TEST", claimed: true, journeyId: claimed.token });
    await db().trialSigningPackage.create({ data: { schoolId, trialId: trial.id, status: "SIGNED" } });
    await finalizeSignedTestJourneyByTrialId(trial.id);
    expect((await invoices()).map(i => [i.awaitingTrialSignature, i.paymentDeadlineAt?.toISOString()]))
      .toEqual([[false, "2026-12-08T12:00:00.000Z"], [false, "2026-12-08T12:00:00.000Z"]]);
  });

  it("charges new regular bills to the third and releases only old automatic admission blocks", async () => {
    const { schoolId, admin, parent, group } = await fixture();
    const [automatic, manual] = await Promise.all(["Автоматически", "Вручную"].map(fullName => db().child.create({
      data: { schoolId, parentId: parent.id, currentGroupId: group.id, fullName, status: "ACTIVE", admissionStatus: "NOT_ADMITTED", cachedLessonBalance: -2 }
    })));
    await db().auditLog.createMany({ data: [automatic, manual].map(child => ({
      schoolId, actorUserId: admin.id, entityType: "Child", entityId: child.id, action: "CHILD_ADMISSION_STATUS_UPDATED",
      newValue: child.id === automatic.id ? { admissionStatus: "NOT_ADMITTED", latestSubscriptionId: null } : { admissionStatus: "NOT_ADMITTED" }
    })) });
    expect(await runAdmissionStatusCheck(admin)).toEqual({ checkedCount: 2, updatedCount: 1, createdTaskCount: 0 });
    expect(await db().child.findUnique({ where: { id: automatic.id } })).toMatchObject({ cachedLessonBalance: -2, admissionStatus: "ADMITTED" });
    expect(await db().child.findUnique({ where: { id: manual.id } })).toMatchObject({ admissionStatus: "NOT_ADMITTED" });
    await db().childGroupMembership.create({ data: { childId: automatic.id, groupId: group.id, startDate: date("2026-12-01") } });
    expect(await ensureMonthlySubscriptionsForGroup(admin, "2026-12", group.id, [automatic.id])).toMatchObject({ createdCount: 1 });
    expect(await db().invoice.findFirst({ where: { childId: automatic.id } })).toMatchObject({ dueDate: date("2026-12-03") });
  });


  it("leaves previously issued bills intact and flags an older signed application with no agreed start", async () => {
    const { schoolId, admin, user, parent, child, coach, group, lessons } = await fixture();
    const trial = await db().trialParticipant.create({ data: {
      schoolId, lessonId: lessons[0].id, groupId: group.id, coachId: coach.id, convertedChildId: child.id, trialAttended: true,
      status: "WANTS_TO_CONTINUE", childName: child.fullName, parentName: parent.fullName, parentPhone: parent.phone
    } });
    const journey = await db().trialTestJourney.create({ data: { schoolId, trialId: trial.id, childBirthDate: date("2021-01-01"), tokenHash: randomUUID() } });
    await db().trialSigningPackage.create({ data: { schoolId, trialId: trial.id, status: "SIGNED" } });
    await expect(confirmParentEnrollment(journey.id, user, { weekday: 0, startDate: null, expectedFirstDate: "2026-11-19" }, "TEST"))
      .rejects.toThrow("Документы уже отправлены");
    await finalizeSignedTestJourneyByTrialId(trial.id);
    expect(await db().invoice.count({ where: { childId: child.id } })).toBe(0);
    const invoice = await db().invoice.create({ data: {
      schoolId, childId: child.id, parentId: parent.id, number: "Старый счёт", amountKopeks: 90000, dueDate: date("2026-11-30"),
      periodStart: date("2026-11-24"), periodEnd: date("2026-11-30"), createdByUserId: admin.id
    } });
    await db().trialParticipant.update({ where: { id: trial.id }, data: { status: "CONVERTED_TO_ACTIVE" } });
    await db().trialTestJourney.update({ where: { id: journey.id }, data: { invoiceId: invoice.id, paymentDueAt: new Date("2026-11-30T12:00:00Z") } });
    await finalizeSignedTestJourneyByTrialId(trial.id);
    expect(await db().invoice.findUniqueOrThrow({ where: { id: invoice.id } })).toEqual(invoice);
  });

  it("reconciles an older claimed enrollment, verifies both signatures through F.Doc, and applies the SBP webhook once", async () => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    const { schoolId, admin, user, parent, child, coach, group, lessons } = await fixture();
    const settings = {
      APP_BASE_URL: "https://azbukadvizheniya.ru",
      FDOC_PROD_ENABLED: "true", FDOC_PUBLIC_BOOKING_ENABLED: "true", FDOC_ENVIRONMENT: "PRODUCTION",
      FDOC_BASE_URL: "https://fdoc.ru", FDOC_REAL_DOCUMENTS: "true", FDOC_MVP_ENABLED: "true",
      FDOC_BOOKING_ALL_GROUPS: "true", FDOC_PRODUCTION_SCHOOL_ID: schoolId,
      FDOC_API_KEY: "test", FDOC_EMPLOYEE_LOGIN: "test", FDOC_EMPLOYEE_PASSWORD: "test",
      FDOC_EMPLOYEE_ID: "staff", FDOC_CORP_ID: "demo",
      FDOC_CONTRACT_TEMPLATE_ID: "contract-template", FDOC_CONSENT_TEMPLATE_ID: "consent-template",
      FDOC_CONTRACT_PARENT_NAME_PARAM_ID: "1", FDOC_CONTRACT_PARENT_PHONE_PARAM_ID: "2",
      FDOC_CONTRACT_CHILD_NAME_PARAM_ID: "3", FDOC_CONTRACT_CHILD_BIRTH_PARAM_ID: "4", FDOC_CONTRACT_GROUP_NAME_PARAM_ID: "5",
      FDOC_CONTRACT_DYNAMIC_TERMS: "true", FDOC_CONTRACT_WEEKLY_SCHEDULE_PARAM_ID: "6",
      FDOC_CONTRACT_LESSON_PRICE_PARAM_ID: "7", FDOC_CONTRACT_PARENT_FILL_PARAM_IDS: "8",
      FDOC_CONSENT_PARENT_NAME_PARAM_ID: "11", FDOC_CONSENT_PARENT_PHONE_PARAM_ID: "12",
      YOOKASSA_SHOP_ID: "test", YOOKASSA_SECRET_KEY: "test"
    };
    for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
    const files = await mkdtemp(join(tmpdir(), "enrollment-fdoc-qa-"));
    vi.stubEnv("FDOC_SIGNED_FILES_DIR", files);
    await db().scheduleTemplate.createMany({ data: [2, 4].map(weekday => ({
      schoolId, branchId: group.branchId, coachId: coach.id, groupId: group.id, startTime: "16:00", endTime: "17:00", weekday
    })) });
    const trial = await db().trialParticipant.create({ data: {
      schoolId, lessonId: lessons[0].id, groupId: group.id, coachId: coach.id, convertedChildId: child.id,
      status: "WANTS_TO_CONTINUE", trialAttended: true, childName: child.fullName, parentName: parent.fullName, parentPhone: parent.phone
    } });
    const journey = await db().trialTestJourney.create({ data: {
      schoolId, trialId: trial.id, childBirthDate: date("2021-01-01"), tokenHash: randomUUID(), mode: "PRODUCTION", attendanceWeekday: 2, scheduleChosenAt: date("2026-11-18")
    } });
    const invite = await db().trialEnrollmentInvite.create({ data: { trialId: trial.id, expiresAt: date("2026-11-22"), claimedAt: date("2026-11-18"), claimedParentId: parent.id } });
    expect(await db().invoice.count({ where: { childId: child.id } })).toBe(0);
    const configured = await issueEnrollmentInvite(admin, trial.id, { weekday: 0, startDate: null, expectedFirstDate: "2026-11-19" });
    expect(configured.path).toContain(invite.id);
    expect(await db().child.count({ where: { schoolId } })).toBe(1);

    const waiting = () => db().trialTestJourney.findUniqueOrThrow({ where: { id: journey.id }, include: { trial: { include: { signingPackage: true } } } });
    const invoice = await db().invoice.findUniqueOrThrow({ where: { id: (await waiting()).invoiceId! } });
    const invoiceById = () => db().invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    let packageRequest: { documentTemplates?: unknown[] } = {};
    let confirmConsent = false;
    const providerId = randomUUID();
    let paymentRequest: { amount?: unknown; payment_method_data?: unknown; metadata?: unknown } = {};
    const fetchMock = vi.fn(async (input: string | URL | Request, request?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      switch (url.pathname) {
        case "/paperless-gateway/api/v1/operator/accessToken": return Response.json({ accessToken: "fake-token" });
        case "/paperless-gateway/api/v1/document/withSigners":
          packageRequest = JSON.parse(String(request?.body));
          return Response.json({ documentsFromTemplates: [
            { templateId: "contract-template", documentId: "contract-doc" },
            { templateId: "consent-template", documentId: "consent-doc" }
          ] });
        case "/paperless-gateway/portal/api/v1/document/status":
          return Response.json({ status: url.searchParams.get("id") === "contract-doc" || confirmConsent ? "SIGNED" : "WAITING" });
        case "/paperless-gateway/portal/api/v1/document":
          return new Response("%PDF-1.4\nQA signed fixture");
        case "/v3/payments":
          paymentRequest = JSON.parse(String(request?.body));
          return Response.json({ id: providerId, status: "pending", amount: paymentRequest.amount, metadata: paymentRequest.metadata,
            confirmation: { type: "redirect", confirmation_url: "https://example.test/qa-sbp" } });
        case `/v3/payments/${providerId}`:
          return Response.json({ id: providerId, status: "succeeded", paid: true, amount: paymentRequest.amount, metadata: paymentRequest.metadata });
        default: throw new Error(`Unexpected QA request: ${url.host}${url.pathname}`);
      }
    });
    try {
      vi.stubGlobal("fetch", fetchMock);
      await reconcileProductionJourney(await waiting());
      await expect(createParentInvoicePayment(user, invoice.id, invoice.amountKopeks)).rejects.toThrow("после подписания");
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await startTestSigning(journey.id, user, "PRODUCTION")).signingStatus).toBe("WAITING");
      expect(packageRequest.documentTemplates?.[0]).toMatchObject({
        templateParams: expect.arrayContaining([expect.objectContaining({ id: 6, value: expect.stringContaining("2 занятия") }), { id: 7, value: "450", isNotEditableByClient: true }])
      });

      await reconcileProductionJourney(await waiting());
      expect((await waiting()).trial.signingPackage).toMatchObject({ status: "WAITING", contractStatus: "SIGNED" });
      expect((await invoiceById()).awaitingTrialSignature).toBe(true);
      confirmConsent = true;
      await reconcileProductionJourney(await waiting());
      expect((await invoiceById()).paymentDeadlineAt?.toISOString()).toBe("2026-12-04T12:00:00.000Z");
      const unchanged = await invoiceById();
      await reconcileProductionJourney(await waiting());
      expect(await invoiceById()).toEqual(unchanged);
      for (const kind of ["contract", "consent"] as const) {
        expect((await getSignedTrialDocument(user, trial.id, kind)).toString()).toMatch(/^%PDF-/);
      }

      vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
      expect(await createParentInvoicePayment(user, invoice.id, invoice.amountKopeks)).toEqual({ checkoutUrl: "https://example.test/qa-sbp" });
      expect(paymentRequest.payment_method_data).toEqual({ type: "sbp" });
      const notice = { type: "notification", event: "payment.succeeded", object: { id: providerId, status: "succeeded", metadata: { schoolId } } };
      expect(await handleYooKassaWebhook(notice)).toMatchObject({ processed: true, duplicate: false });
      expect(await handleYooKassaWebhook(notice)).toMatchObject({ processed: true, duplicate: true });
      expect(await db().payment.count({ where: { invoiceId: invoice.id, status: "SUCCEEDED" } })).toBe(1);
      expect(await invoiceById()).toMatchObject({ status: "PAID", amountKopeks: 135000, paidAmountKopeks: 135000 });
      expect(await db().childGroupMembership.findFirst({ where: { childId: child.id } })).toMatchObject({ startDate: date("2026-11-19") });
      expect(await db().billingAdjustment.count({ where: { childId: child.id } })).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      await rm(files, { recursive: true, force: true });
    }
  });

});
