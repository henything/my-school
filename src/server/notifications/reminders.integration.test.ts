import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { handleYooKassaWebhook, reconcilePendingInvoicePayments } from "@/server/payments/payment-service";
import { DEFAULT_NOTIFICATION_SETTINGS } from "./settings";
import { updateNotificationSettings } from "./settings-service";
import { cancelReminder, confirmReminder, notificationOverview, reminderPreview, saveNotificationContact, verifyNotificationContact } from "./reminder-service";
import { planAutomaticReminders, processNotificationQueue } from "./queue";
import { syncParentVkContact, syncSavedVkContactPage, syncVkContactsInBackground } from "./contact-sync";
import { createParent, updateParent } from "@/server/parents/parent-service";

describe.skipIf(!process.env.SBP_TEST_DATABASE_URL)("VK reminders with PostgreSQL (VK mocked)", () => {
  const schools: string[] = [];
  const now = new Date("2026-12-11T08:00:00Z");
  const db = () => getPrisma();
  async function fixture() {
    const schoolId = randomUUID(); schools.push(schoolId);
    await db().school.create({ data: { id: schoolId, name: "Reminder tests", slug: randomUUID() } });
    const user = await db().user.create({ data: { schoolId, login: randomUUID(), displayName: "Admin", role: "ADMIN", passwordHash: "test" } });
    const admin: CurrentUser = { id: user.id, schoolId, login: user.login, displayName: user.displayName, role: "ADMIN" };
    const parent = await db().parent.create({ data: { schoolId, fullName: "Родитель теста" } });
    const parentUser = await db().user.create({ data: { schoolId, login: randomUUID(), displayName: "Parent", role: "PARENT", passwordHash: "test" } });
    await db().parentAccount.create({ data: { schoolId, parentId: parent.id, userId: parentUser.id, status: "ACTIVE" } });
    const child = await db().child.create({ data: { schoolId, parentId: parent.id, fullName: "Test child" } });
    const invoice = await db().invoice.create({ data: { schoolId, parentId: parent.id, childId: child.id, createdByUserId: admin.id, number: "Счёт 1", status: "ISSUED", amountKopeks: 450000, dueDate: new Date("2026-12-10") } });
    await db().notificationContact.create({ data: { schoolId, parentId: parent.id, vkUserId: "12345", confirmedAt: now, permission: "ALLOWED" } });
    await db().notificationSettings.create({ data: { schoolId, ...DEFAULT_NOTIFICATION_SETTINGS, enabled: true, automationStartsAt: new Date("2026-12-01") } });
    vi.stubEnv("VK_SCHOOL_ID", schoolId); vi.stubEnv("VK_GROUP_ID", "111"); vi.stubEnv("VK_ACCESS_TOKEN", "test-token"); vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "true");
    const sends: Array<URLSearchParams> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("messages.send")) { sends.push(new URLSearchParams(String(init.body))); return Response.json({ response: 123 }); }
      return Response.json({ response: { is_allowed: 1 } });
    }));
    return { schoolId, admin, parent, child, invoice, sends };
  }
  afterEach(async () => {
    vi.unstubAllEnvs(); vi.unstubAllGlobals();
    for (const schoolId of schools.splice(0)) {
      await db().notificationItem.deleteMany({ where: { delivery: { schoolId } } });
      await db().notificationDelivery.deleteMany({ where: { schoolId } });
      await db().notificationContact.deleteMany({ where: { schoolId } });
      await db().notificationSettings.deleteMany({ where: { schoolId } });
      await db().task.deleteMany({ where: { schoolId } });
      await db().auditLog.deleteMany({ where: { schoolId } });
      await db().paymentWebhookEvent.deleteMany({ where: { schoolId } });
      await db().paymentAttempt.deleteMany({ where: { schoolId } });
      await db().payment.deleteMany({ where: { schoolId } });
      await db().invoice.deleteMany({ where: { schoolId } });
      await db().parentAccount.deleteMany({ where: { schoolId } });
      await db().child.deleteMany({ where: { schoolId } });
      await db().parent.deleteMany({ where: { schoolId } });
      await db().user.deleteMany({ where: { schoolId } });
      await db().school.delete({ where: { id: schoolId } });
    }
  });

  async function pendingPayment(f: Awaited<ReturnType<typeof fixture>>, amountKopeks = 450000) {
    vi.stubEnv("YOOKASSA_SHOP_ID", "test-shop"); vi.stubEnv("YOOKASSA_SECRET_KEY", "test-key");
    const providerPaymentId = randomUUID();
    await db().payment.create({ data: { schoolId: f.schoolId, invoiceId: f.invoice.id, parentId: f.parent.id, childId: f.child.id, provider: "YOOKASSA", providerPaymentId, status: "PENDING", amountKopeks } });
    await db().paymentAttempt.create({ data: { schoolId: f.schoolId, invoiceId: f.invoice.id, parentId: f.parent.id, provider: "YOOKASSA", providerPaymentId, status: "PENDING", amountKopeks } });
    const payment = { id: providerPaymentId, status: "succeeded", paid: true, amount: { value: (amountKopeks / 100).toFixed(2), currency: "RUB" }, metadata: { schoolId: f.schoolId, invoiceId: f.invoice.id } };
    const original = global.fetch;
    const lookup = vi.fn(async (url: string, init?: RequestInit) => url.startsWith("https://api.yookassa.ru/") ? Response.json(payment) : original(url, init));
    vi.stubGlobal("fetch", lookup);
    // Real current dates make overview assertions independent of the test clock.
    await db().invoice.update({ where: { id: f.invoice.id }, data: { dueDate: new Date("2020-01-01") } });
    return { payment, lookup };
  }

  it("refresh reconciles a paid invoice without a webhook, deduplicates lookups and concurrent webhook credits", async () => {
    const f = await fixture(); const { payment, lookup } = await pendingPayment(f);
    const [overview] = await Promise.all([notificationOverview(f.admin), handleYooKassaWebhook({ type: "notification", event: "payment.succeeded", object: payment })]);
    expect(overview.parents[0].overdueCount).toBe(0);
    expect(overview.parents[0].paymentCheckError).toBeNull();
    expect((await db().invoice.findUniqueOrThrow({ where: { id: f.invoice.id } })).paidAmountKopeks).toBe(450000);
    expect(await db().payment.count({ where: { schoolId: f.schoolId, status: "SUCCEEDED" } })).toBe(1);
    await notificationOverview(f.admin);
    expect(lookup.mock.calls.filter(([url]) => url.startsWith("https://api.yookassa.ru/"))).toHaveLength(2);
    expect(f.sends).toHaveLength(0);
  });

  it("keeps only the unpaid balance after a confirmed partial payment", async () => {
    const f = await fixture(); await pendingPayment(f, 100000);
    const overview = await notificationOverview(f.admin);
    expect(overview.parents[0].overdueCount).toBe(1);
    const preview = await reminderPreview(f.admin, f.parent.id, now);
    expect(preview.message).toContain("3 500,00");
  });

  it.each(["outage", "mismatch"])("blocks overview, preview and queued sends after payment check %s", async failure => {
    const f = await fixture();
    const preview = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, preview.id!, now);
    const { payment } = await pendingPayment(f);
    vi.stubGlobal("fetch", vi.fn(async () => failure === "outage" ? Response.json({}, { status: 503 }) : Response.json({ ...payment, metadata: { ...payment.metadata, schoolId: randomUUID() } })));
    expect((await notificationOverview(f.admin)).parents[0].paymentCheckError).toContain("Не удалось проверить оплату");
    await expect(reminderPreview(f.admin, f.parent.id, now)).rejects.toThrow("Не удалось проверить оплату");
    await processNotificationQueue(f.schoolId, now);
    const d = await db().notificationDelivery.findUniqueOrThrow({ where: { id: preview.id! } });
    expect(d.status).toBe("RETRY"); expect(d.attempts).toBe(0); expect(f.sends).toHaveLength(0);
    expect((await db().invoice.findUniqueOrThrow({ where: { id: f.invoice.id } })).paidAmountKopeks).toBe(0);
  });

  it("rechecks before confirmation and before sending an already queued reminder", async () => {
    const f = await fixture();
    const preview = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, preview.id!, now);
    await pendingPayment(f);
    await processNotificationQueue(f.schoolId, now);
    expect(f.sends).toHaveLength(0);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: preview.id! } })).status).toBe("CANCELLED");
    const second = await fixture(); const p = await reminderPreview(second.admin, second.parent.id, now); await pendingPayment(second);
    await expect(confirmReminder(second.admin, p.id!, now)).rejects.toThrow("Счета изменились");
  });

  it("does not credit canceled payments or reconcile another school", async () => {
    const f = await fixture(); const { payment, lookup } = await pendingPayment(f);
    payment.status = "canceled"; payment.paid = false;
    expect((await reconcilePendingInvoicePayments(randomUUID())).size).toBe(0); expect(lookup).not.toHaveBeenCalled();
    const overview = await notificationOverview(f.admin);
    expect(overview.parents[0].overdueCount).toBe(1); expect(overview.parents[0].paymentCheckError).toBeNull();
    expect((await db().payment.findFirstOrThrow({ where: { schoolId: f.schoolId } })).status).toBe("CANCELLED");
  });

  it("checks pending payments again on every refresh and recovers after an outage", async () => {
    const f = await fixture(); const { payment, lookup } = await pendingPayment(f);
    payment.status = "pending"; payment.paid = false;
    expect((await notificationOverview(f.admin)).parents[0].overdueCount).toBe(1);
    payment.status = "succeeded"; payment.paid = true;
    expect((await notificationOverview(f.admin)).parents[0].overdueCount).toBe(0);
    expect(lookup.mock.calls.filter(([url]) => url.startsWith("https://api.yookassa.ru/"))).toHaveLength(2);
  });

  it.each(["credentials", "inflight"])("blocks only the affected family with unavailable %s", async failure => {
    const f = await fixture(); const { lookup } = await pendingPayment(f);
    const other = await db().parent.create({ data: { schoolId: f.schoolId, fullName: "Другая семья" } });
    if (failure === "credentials") vi.stubEnv("YOOKASSA_SECRET_KEY", "");
    else {
      await db().payment.deleteMany({ where: { schoolId: f.schoolId } });
      await db().paymentAttempt.updateMany({ where: { schoolId: f.schoolId }, data: { providerPaymentId: null, status: "CREATED" } });
    }
    const overview = await notificationOverview(f.admin);
    expect(overview.parents.find(p => p.id === f.parent.id)?.paymentCheckError).toContain("Не удалось проверить оплату");
    expect(overview.parents.find(p => p.id === other.id)?.paymentCheckError).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("groups overdue invoices, requires preview confirmation and deduplicates concurrent workers", async () => {
    const f = await fixture();
    await db().invoice.create({ data: { schoolId: f.schoolId, parentId: f.parent.id, childId: f.child.id, createdByUserId: f.admin.id, number: "Счёт 2", status: "PARTIALLY_PAID", amountKopeks: 100000, paidAmountKopeks: 50000, dueDate: new Date("2026-12-09") } });
    const preview = await reminderPreview(f.admin, f.parent.id, now);
    expect(preview.message).toContain("Счёт 1"); expect(preview.message).toContain("Счёт 2"); expect(preview.message).toContain("5 000,00");
    expect(f.sends).toHaveLength(0);
    await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(0);
    await confirmReminder(f.admin, preview.id!, now);
    await confirmReminder(f.admin, preview.id!, now);
    await Promise.all([processNotificationQueue(f.schoolId, now), processNotificationQueue(f.schoolId, now)]);
    expect(f.sends).toHaveLength(1);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: preview.id! } })).status).toBe("SENT");
    const second = await reminderPreview(f.admin, f.parent.id, now);
    await expect(confirmReminder(f.admin, second.id!, now)).rejects.toThrow("интервал");
  });

  it.each(["paid", "deadline", "partial"])("cancels a queued message after %s changes", async change => {
    const f = await fixture(); const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    await db().invoice.update({ where: { id: f.invoice.id }, data: change === "paid" ? { status: "PAID", paidAmountKopeks: 450000 } : change === "deadline" ? { dueDate: new Date("2026-12-20") } : { status: "PARTIALLY_PAID", paidAmountKopeks: 1000 } });
    await processNotificationQueue(f.schoolId, now);
    expect(f.sends).toHaveLength(0); expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("CANCELLED");
  });

  it("retries transient errors with the same provider id and frozen text", async () => {
    const f = await fixture(); const calls: string[] = []; let fail = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (!url.endsWith("messages.send")) return Response.json({ response: { is_allowed: 1 } });
      calls.push(String(init.body)); return Response.json(fail ? { error: { error_code: 6 } } : { response: 777 });
    }));
    const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    await processNotificationQueue(f.schoolId, now);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("RETRY");
    fail = false; await processNotificationQueue(f.schoolId, new Date(now.getTime() + 5 * 60000));
    expect(calls).toHaveLength(2); expect(calls[0]).toBe(calls[1]);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).attempts).toBe(2);
  });

  it("marks permission denial terminal, creates an admin task once and stops automatic retries", async () => {
    const f = await fixture();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ response: { is_allowed: 0 } })));
    await planAutomaticReminders(f.schoolId, now); await processNotificationQueue(f.schoolId, now);
    expect((await db().notificationDelivery.findFirstOrThrow({ where: { schoolId: f.schoolId } })).status).toBe("FAILED");
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).permission).toBe("DENIED");
    await planAutomaticReminders(f.schoolId, new Date("2026-12-15T08:00:00Z"));
    expect(await db().task.count({ where: { schoolId: f.schoolId, relatedEntityType: "InvoiceReminder" } })).toBe(1);
    expect(await db().notificationDelivery.count({ where: { schoolId: f.schoolId } })).toBe(1);
  });

  it("respects start date, send time, interval and reminder cap; then creates a task", async () => {
    const f = await fixture();
    await db().notificationSettings.update({ where: { schoolId: f.schoolId }, data: { automationStartsAt: new Date("2026-12-11") } });
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(0);
    await db().notificationSettings.update({ where: { schoolId: f.schoolId }, data: { automationStartsAt: new Date("2026-12-01") } });
    expect((await planAutomaticReminders(f.schoolId, new Date("2026-12-11T07:59:00Z"))).queued).toBe(0);
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(1); await processNotificationQueue(f.schoolId, now);
    expect((await planAutomaticReminders(f.schoolId, new Date("2026-12-12T08:00:00Z"))).queued).toBe(0);
    const second = new Date("2026-12-14T08:00:00Z"); await planAutomaticReminders(f.schoolId, second); await processNotificationQueue(f.schoolId, second);
    const third = new Date("2026-12-17T08:00:00Z"); await planAutomaticReminders(f.schoolId, third); await planAutomaticReminders(f.schoolId, third);
    expect(f.sends).toHaveLength(2); expect(await db().task.count({ where: { schoolId: f.schoolId, relatedEntityType: "InvoiceReminder" } })).toBe(1);
  });

  it("counts days from issuance but never sends before the payment deadline", async () => {
    const f = await fixture();
    await db().notificationSettings.update({ where: { schoolId: f.schoolId }, data: { firstReminderBasis: "ISSUED", firstReminderDays: 3 } });
    await db().invoice.update({ where: { id: f.invoice.id }, data: { issuedAt: new Date("2026-12-09T12:00:00Z") } });
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(0);
    const later = new Date("2026-12-12T08:00:00Z");
    expect((await planAutomaticReminders(f.schoolId, later)).queued).toBe(1);
    await processNotificationQueue(f.schoolId, later);
    expect(f.sends).toHaveLength(1);
    const other = await fixture();
    await db().notificationSettings.update({ where: { schoolId: other.schoolId }, data: { firstReminderBasis: "ISSUED", firstReminderDays: 3 } });
    await db().invoice.update({ where: { id: other.invoice.id }, data: { issuedAt: new Date("2026-12-01T12:00:00Z"), dueDate: new Date("2026-12-15") } });
    expect((await planAutomaticReminders(other.schoolId, now)).queued).toBe(0);
    expect((await planAutomaticReminders(other.schoolId, new Date("2026-12-15T08:00:00Z"))).queued).toBe(0);
    expect((await planAutomaticReminders(other.schoolId, new Date("2026-12-16T08:00:00Z"))).queued).toBe(1);
  });

  it("respects unsigned documents and the exact payment deadline on the same calendar day", async () => {
    const f = await fixture();
    await db().invoice.update({ where: { id: f.invoice.id }, data: { awaitingTrialSignature: true, paymentDeadlineAt: now, dueDate: new Date("2026-12-11") } });
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(0);
    await expect(reminderPreview(f.admin, f.parent.id, now)).rejects.toThrow("нет просроченных");
    await db().invoice.update({ where: { id: f.invoice.id }, data: { awaitingTrialSignature: false } });
    expect((await planAutomaticReminders(f.schoolId, new Date(now.getTime() - 1))).queued).toBe(0);
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(1);
    await db().invoice.update({ where: { id: f.invoice.id }, data: { paymentDeadlineAt: new Date(now.getTime() + 3600000) } });
    await processNotificationQueue(f.schoolId, now);
    expect(f.sends).toHaveLength(0);
    expect((await db().notificationDelivery.findFirstOrThrow({ where: { schoolId: f.schoolId } })).status).toBe("CANCELLED");
  });

  it("includes exact deadlines after Moscow midnight on the activation date", async () => {
    const f = await fixture();
    await db().notificationSettings.update({ where: { schoolId: f.schoolId }, data: { automationStartsAt: new Date("2026-12-11T21:10:00Z"), sendTime: "00:00" } });
    await db().invoice.update({ where: { id: f.invoice.id }, data: { dueDate: new Date("2026-12-12"), paymentDeadlineAt: new Date("2026-12-11T21:30:00Z") } });
    const afterDeadline = new Date("2026-12-11T21:31:00Z");
    expect((await planAutomaticReminders(f.schoolId, afterDeadline)).queued).toBe(1);
    await processNotificationQueue(f.schoolId, afterDeadline); expect(f.sends).toHaveLength(1);
  });

  it("logs a blocked automatic notification once per day and can send after the binding is fixed", async () => {
    const f = await fixture();
    await db().notificationContact.delete({ where: { parentId: f.parent.id } });
    await planAutomaticReminders(f.schoolId, now); await planAutomaticReminders(f.schoolId, now);
    const log = await notificationOverview(f.admin);
    expect(log.history).toHaveLength(1);
    expect(log.history[0]).toMatchObject({ status: "SKIPPED", attempts: 0, invoiceNumbers: ["Счёт 1"], error: "Не задан профиль VK родителя." });
    await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(0);
    await db().notificationContact.create({ data: { schoolId: f.schoolId, parentId: f.parent.id, vkUserId: "12345", confirmedAt: now, permission: "ALLOWED" } });
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(1);
    await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(1);
    expect((await notificationOverview(f.admin)).history).toHaveLength(2);
  });

  it("invalidates an old automatic schedule on settings changes while retaining manual messages", async () => {
    const f = await fixture();
    await planAutomaticReminders(f.schoolId, now);
    const queued = await db().notificationDelivery.findFirstOrThrow({ where: { schoolId: f.schoolId, status: "QUEUED" } });
    await updateNotificationSettings(f.admin, { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: true, firstReminderDays: 3 });
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe("CANCELLED");
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(0);
    expect((await planAutomaticReminders(f.schoolId, new Date("2026-12-13T08:00:00Z"))).queued).toBe(1);
    await db().notificationDelivery.updateMany({ where: { schoolId: f.schoolId, status: "QUEUED" }, data: { automatic: false } });
    await updateNotificationSettings(f.admin, { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false });
    expect(await db().notificationDelivery.count({ where: { schoolId: f.schoolId, status: "QUEUED", automatic: false } })).toBe(1);
  });

  it("keeps the queue on an unchanged save and can replan changed rules on the same day", async () => {
    const f = await fixture();
    await planAutomaticReminders(f.schoolId, now);
    const queued = await db().notificationDelivery.findFirstOrThrow({ where: { schoolId: f.schoolId, status: "QUEUED" } });
    await updateNotificationSettings(f.admin, { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: true });
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe("QUEUED");
    await updateNotificationSettings(f.admin, { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: true, maxReminders: 3 });
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(1);
    await processNotificationQueue(f.schoolId, now);
    expect(f.sends).toHaveLength(1);
    expect((await planAutomaticReminders(f.schoolId, now)).queued).toBe(0);
  });

  it("returns only the latest fifty log records and excludes previews", async () => {
    const f = await fixture();
    await db().notificationDelivery.createMany({ data: Array.from({ length: 53 }, (_, index) => ({
      schoolId: f.schoolId, parentId: f.parent.id, status: index === 52 ? "PREVIEW" as const : "FAILED" as const,
      automatic: false, dedupeKey: randomUUID(), vkUserId: "12345", vkGroupId: "111", message: `Log ${index}`,
      paymentUrl: "https://example.test/parent/payments", snapshotHash: "test", expiresAt: now,
      error: "Test error", createdAt: new Date(now.getTime() + index * 1000)
    })) });
    const log = await notificationOverview(f.admin);
    expect(log.history).toHaveLength(50);
    expect(log.history[0].message).toBe("Log 51");
    expect(log.history.at(-1)?.message).toBe("Log 2");
    expect(log.history.some(row => row.status === "PREVIEW")).toBe(false);
  });

  it("gates all sends, recovers expired leases, and permits administrative cancellation", async () => {
    const f = await fixture(); const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "false"); await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(0);
    vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "true");
    await db().notificationDelivery.update({ where: { id: p.id! }, data: { status: "PROCESSING", lockedUntil: new Date(now.getTime() - 1) } });
    await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(1);
    const other = await fixture(); const preview = await reminderPreview(other.admin, other.parent.id, now); await confirmReminder(other.admin, preview.id!, now);
    await cancelReminder(other.admin, preview.id!); await processNotificationQueue(other.schoolId, now); expect(other.sends).toHaveLength(0);
  });

  it("protects tenants and roles, rejects stale previews and resets permission on rebind", async () => {
    const f = await fixture(); const p = await reminderPreview(f.admin, f.parent.id, now);
    await expect(reminderPreview({ ...f.admin, role: "COACH" }, f.parent.id, now)).rejects.toThrow();
    await expect(notificationOverview({ ...f.admin, role: "PARENT" })).rejects.toThrow();
    await expect(confirmReminder({ ...f.admin, schoolId: randomUUID() }, p.id!, now)).rejects.toThrow();
    await expect(confirmReminder(f.admin, p.id!, new Date(now.getTime() + 11 * 60000))).rejects.toThrow("устарел");
    await saveNotificationContact(f.admin, f.parent.id, { vkUserId: "67890", identityConfirmed: true });
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).permission).toBe("UNKNOWN");
    await verifyNotificationContact(f.admin, f.parent.id);
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).permission).toBe("ALLOWED");
    await updateNotificationSettings(f.admin, { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false });
    expect((await db().notificationSettings.findUniqueOrThrow({ where: { schoolId: f.schoolId } })).automationStartsAt).toBeNull();
  });

  it("caps transient retries and does not send an expired queued reminder", async () => {
    const f = await fixture();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.endsWith("messages.send") ? { error: { error_code: 6 } } : { response: { is_allowed: 1 } })));
    const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    for (const minutes of [0, 5, 15, 30, 60]) await processNotificationQueue(f.schoolId, new Date(now.getTime() + minutes * 60000));
    const failed = await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } });
    expect(failed.status).toBe("FAILED"); expect(failed.attempts).toBe(4);
    const other = await fixture(); const next = await reminderPreview(other.admin, other.parent.id, now); await confirmReminder(other.admin, next.id!, now);
    await processNotificationQueue(other.schoolId, new Date("2026-12-12T08:00:00Z"));
    expect(other.sends).toHaveLength(0);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: next.id! } })).status).toBe("CANCELLED");
  });

  it("cancels pending messages on contact changes and closes resolved admin tasks", async () => {
    const f = await fixture(); const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    await saveNotificationContact(f.admin, f.parent.id, { vkUserId: "67890", identityConfirmed: true });
    await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(0);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("CANCELLED");
    await planAutomaticReminders(f.schoolId, now);
    expect(await db().task.count({ where: { schoolId: f.schoolId, relatedEntityType: "InvoiceReminder", status: "OPEN" } })).toBe(1);
    await db().invoice.update({ where: { id: f.invoice.id }, data: { status: "PAID", paidAmountKopeks: 450000 } });
    await planAutomaticReminders(f.schoolId, now);
    expect(await db().task.count({ where: { schoolId: f.schoolId, relatedEntityType: "InvoiceReminder", status: "OPEN" } })).toBe(0);
  });

  it("keeps school settings writable while VK is responding to another request", async () => {
    const f = await fixture(); const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    let entered!: () => void; let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (!url.endsWith("messages.send")) return Response.json({ response: { is_allowed: 1 } });
      entered(); await finish; return Response.json({ response: 123 });
    }));
    const processing = processNotificationQueue(f.schoolId, now);
    await started;
    try { await updateNotificationSettings(f.admin, { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: false }); }
    finally { release(); }
    await processing;
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("SENT");
  });

  it("syncs an existing saved vanity URL before any overdue invoice and keeps the permanent id", async () => {
    const f = await fixture();
    await db().notificationContact.delete({ where: { parentId: f.parent.id } });
    await db().invoice.update({ where: { id: f.invoice.id }, data: { dueDate: new Date("2099-12-10") } });
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "@parent_name" });
    let resolutions = 0;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("utils.resolveScreenName")) { resolutions++; return Response.json({ response: { type: "user", object_id: resolutions === 1 ? 12345 : 67890 } }); }
      return Response.json({ response: { is_allowed: 1 } });
    }); vi.stubGlobal("fetch", fetch);
    vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "false");
    await syncVkContactsInBackground(f.schoolId);
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } }))).toMatchObject({ vkUserId: "12345", sourceProfileKey: "parent_name", permission: "ALLOWED" });
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "http://m.vk.com/Parent_Name/?from=search" });
    await syncParentVkContact(f.schoolId, f.parent.id);
    expect(resolutions).toBe(1);
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).vkUserId).toBe("12345");
    expect(fetch.mock.calls.some(([url]) => url.endsWith("messages.send"))).toBe(false);
  });

  it("refreshes a changed saved URL, cancels old recipients and removes a cleared binding", async () => {
    const f = await fixture();
    await saveNotificationContact(f.admin, f.parent.id, { vkUserId: "12345", identityConfirmed: true });
    await verifyNotificationContact(f.admin, f.parent.id);
    const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "https://vk.ru/id67890" });
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("CANCELLED");
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).permission).toBe("UNKNOWN");
    await syncParentVkContact(f.schoolId, f.parent.id);
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } }))).toMatchObject({ vkUserId: "67890", sourceProfileKey: "id67890", permission: "ALLOWED" });
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: null });
    expect(await db().notificationContact.findUnique({ where: { parentId: f.parent.id } })).toBeNull();
    expect(f.sends).toHaveLength(0);
  });

  it("automatically pages through saved sources without debt and picks up newly created and edited parents", async () => {
    const f = await fixture();
    vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "false");
    const parents: Array<{ id: string }> = [];
    for (let index = 0; index < 7; index++) parents.push(await createParent(f.admin, {
      fullName: `New parent ${index}`, phone: `7900123450${index}`, vkProfileUrl: `https://vk.ru/id${20000 + index}`
    }));
    let afterId: string | undefined; let total = 0; let pages = 0;
    do {
      const batch = await syncSavedVkContactPage(f.schoolId, afterId, { onlyStale: true });
      expect(batch.results.every(r => r.status === "SYNCED")).toBe(true);
      total += batch.results.length; pages++;
      afterId = batch.nextCursor ?? undefined;
    } while (afterId);
    expect(total).toBe(7); expect(pages).toBe(3);
    expect((await syncSavedVkContactPage(f.schoolId, undefined, { onlyStale: true })).results).toHaveLength(0);
    const overview = await notificationOverview(f.admin);
    expect(overview.parents.find(p => p.id === parents[0].id)).toMatchObject({ vkProfileUrl: "https://vk.ru/id20000", overdueCount: 0, contact: { vkUserId: "20000" } });
    await updateParent(f.admin, parents[0].id, { vkProfileUrl: "https://vk.ru/id29999" });
    expect((await syncSavedVkContactPage(f.schoolId, undefined, { onlyStale: true })).results).toHaveLength(1);
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: parents[0].id } })).vkUserId).toBe("29999");
    expect(f.sends).toHaveLength(0);
  });

  it("blocks duplicate URLs and conflicts with a manually confirmed different recipient", async () => {
    const f = await fixture();
    const second = await db().parent.create({ data: { schoolId: f.schoolId, fullName: "Duplicate", vkProfileUrl: "https://vk.ru/id12345" } });
    expect((await syncParentVkContact(f.schoolId, second.id)).status).toBe("ERROR");
    expect(await db().notificationContact.findUnique({ where: { parentId: second.id } })).toBeNull();
    await db().parent.update({ where: { id: f.parent.id }, data: { vkProfileUrl: "https://vk.ru/id67890" } });
    expect((await syncParentVkContact(f.schoolId, f.parent.id)).status).toBe("ERROR");
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } }))).toMatchObject({ vkUserId: "12345", permission: "UNKNOWN" });
    expect((await db().parent.findUniqueOrThrow({ where: { id: f.parent.id } })).vkSyncError).toContain("другой профиль");
    expect((await syncParentVkContact(f.schoolId, f.parent.id, f.admin.id, { allowManualRebind: true, expectedProfileUrl: "https://vk.ru/id67890" })).status).toBe("SYNCED");
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).vkUserId).toBe("67890");
    // Explicit editing still cannot steal a profile assigned to another parent.
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "https://vk.ru/id12345" });
    await syncParentVkContact(f.schoolId, second.id);
    expect((await syncParentVkContact(f.schoolId, f.parent.id, f.admin.id, { allowManualRebind: true, expectedProfileUrl: "https://vk.ru/id12345" })).status).toBe("ERROR");
    expect(f.sends).toHaveLength(0);
  });

  it.each(["archived", "merged"])("releases an inactive %s profile, cancels its pending message and excludes it from sync", async kind => {
    const f = await fixture();
    const preview = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, preview.id!, now);
    const target = await db().parent.create({ data: { schoolId: f.schoolId, fullName: "Active target", vkProfileUrl: "https://vk.ru/id12345" } });
    await db().parent.update({ where: { id: f.parent.id }, data: kind === "archived" ? { archivedAt: now } : { mergedIntoParentId: target.id } });
    expect((await syncParentVkContact(f.schoolId, target.id)).status).toBe("SYNCED");
    expect(await db().notificationContact.findUnique({ where: { parentId: f.parent.id } })).toBeNull();
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: target.id } })).vkUserId).toBe("12345");
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: preview.id! } })).status).toBe("CANCELLED");
    expect((await syncSavedVkContactPage(f.schoolId)).results.map(r => r.parentId)).not.toContain(f.parent.id);
    expect((await notificationOverview(f.admin)).parents.map(p => p.id)).not.toContain(f.parent.id);
    await processNotificationQueue(f.schoolId, now); expect(f.sends).toHaveLength(0);
  });

  it("does not apply an explicit manual-rebind approval to a concurrently changed source", async () => {
    const f = await fixture();
    const approved = "https://vk.ru/id67890";
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: approved });
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "https://vk.ru/id99999" });
    const result = await syncParentVkContact(f.schoolId, f.parent.id, f.admin.id, { allowManualRebind: true, expectedProfileUrl: approved });
    expect(result).toMatchObject({ status: "SKIPPED", error: expect.stringContaining("Данные изменились") });
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).vkUserId).toBe("12345");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(f.sends).toHaveLength(0);
  });

  it("rejects groups and malformed URLs without creating a recipient", async () => {
    const f = await fixture(); await db().notificationContact.delete({ where: { parentId: f.parent.id } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ response: { type: "group", object_id: 12345 } })));
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "https://vk.ru/a_community" });
    expect((await syncParentVkContact(f.schoolId, f.parent.id)).status).toBe("ERROR");
    expect(await db().notificationContact.findUnique({ where: { parentId: f.parent.id } })).toBeNull();
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "https://evil.test/name" });
    expect((await syncParentVkContact(f.schoolId, f.parent.id)).status).toBe("ERROR");
  });

  it("cannot apply a stale resolution after a concurrent profile edit", async () => {
    const f = await fixture(); await db().notificationContact.delete({ where: { parentId: f.parent.id } });
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "@old_name" });
    let entered!: () => void; let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const finish = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("utils.resolveScreenName")) { entered(); await finish; return Response.json({ response: { type: "user", object_id: 12345 } }); }
      return Response.json({ response: { is_allowed: 1 } });
    }));
    const pending = syncParentVkContact(f.schoolId, f.parent.id);
    await started;
    await updateParent(f.admin, f.parent.id, { vkProfileUrl: "@new_name" }); release();
    expect((await pending).status).toBe("SKIPPED");
    expect(await db().notificationContact.findUnique({ where: { parentId: f.parent.id } })).toBeNull();
  });

  it("prevents sending to a stale source even when a write bypasses the parent form", async () => {
    const f = await fixture(); const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    await db().parent.update({ where: { id: f.parent.id }, data: { vkProfileUrl: "https://vk.ru/id67890" } });
    await processNotificationQueue(f.schoolId, now);
    expect(f.sends).toHaveLength(0);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("CANCELLED");
  });

  it("keeps valid queued deliveries retryable during a temporary permission refresh failure", async () => {
    const f = await fixture();
    await saveNotificationContact(f.admin, f.parent.id, { vkUserId: "12345", identityConfirmed: true });
    await verifyNotificationContact(f.admin, f.parent.id);
    const p = await reminderPreview(f.admin, f.parent.id, now); await confirmReminder(f.admin, p.id!, now);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { error_code: 6 } })));
    expect((await syncParentVkContact(f.schoolId, f.parent.id)).status).toBe("ERROR");
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("QUEUED");
    expect((await db().notificationContact.findUniqueOrThrow({ where: { parentId: f.parent.id } })).permission).toBe("ALLOWED");
    await processNotificationQueue(f.schoolId, now);
    expect((await db().notificationDelivery.findUniqueOrThrow({ where: { id: p.id! } })).status).toBe("RETRY");
  });
});
