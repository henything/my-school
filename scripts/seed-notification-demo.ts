import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Invoice, InvoiceStatus, NotificationStatus, Parent } from "../src/generated/prisma/client";
import { getPrisma } from "../src/server/db/prisma";
import { hashPassword } from "../src/server/auth/password";
import { DEFAULT_NOTIFICATION_SETTINGS } from "../src/server/notifications/settings";
import { invoicesHash, moscowKey, reminderMessage } from "../src/server/notifications/reminder-rules";

const SLUG = "local-notification-demo";
const manifestPath = resolve(".local-backups/notification-demo.json");
const db = getPrisma();

async function main() {
  const source = new URL(process.env.DATABASE_URL!);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(source.hostname)) throw new Error("Демо-данные разрешены только в локальной PostgreSQL.");
  if (process.env.NOTIFICATIONS_DELIVERY_ENABLED === "true") throw new Error("Перед подготовкой демо выключите реальную отправку уведомлений.");
  const existing = await db.school.findUnique({ where: { slug: SLUG } });
  if (existing) {
    if (!existsSync(manifestPath)) throw new Error("Тестовая школа уже существует, но файл доступов отсутствует. Данные не перезаписаны.");
    const saved = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (saved.schoolId !== existing.id) throw new Error("Файл доступов не соответствует тестовой школе.");
    console.log(JSON.stringify({ reused: true, manifestPath, accounts: saved.accounts, password: saved.password }, null, 2));
    return;
  }
  const logins = ["test_notify_admin", "test_notify_parent", "test_notify_parent_other", "test_notify_coach"];
  if (await db.user.count({ where: { login: { in: [...logins, "test_notify_invited"] } } })) throw new Error("Один из тестовых логинов уже занят. Существующие аккаунты не изменены.");
  const password = `Demo-${randomBytes(12).toString("base64url")}`;
  const passwordHash = await hashPassword(password);
  const now = new Date();
  const today = new Date(`${moscowKey(now)}T00:00:00Z`);
  const day = (offset: number) => new Date(today.getTime() + offset * 86400000);
  const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3600000);
  const periodStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));

  const data = await db.$transaction(async tx => {
    const school = await tx.school.create({ data: { name: "ТЕСТ · Уведомления (локально)", slug: SLUG } });
    const schoolId = school.id;
    const createUser = (login: string, role: "SUPER_ADMIN" | "PARENT" | "COACH", displayName: string) => tx.user.create({ data: { schoolId, login, role, displayName, passwordHash } });
    const admin = await createUser(logins[0], "SUPER_ADMIN", "ТЕСТ · Администратор уведомлений");
    await tx.adminProfile.create({ data: { schoolId, userId: admin.id } });
    const parentUser = await createUser(logins[1], "PARENT", "ТЕСТ · Семья Орловых");
    const otherParentUser = await createUser(logins[2], "PARENT", "ТЕСТ · Другая семья");
    const coachUser = await createUser(logins[3], "COACH", "ТЕСТ · Тренер уведомлений");
    const coach = await tx.coachProfile.create({ data: { schoolId, userId: coachUser.id, notes: "Локальный тест разграничения доступа." } });
    const branch = await tx.branch.create({ data: { schoolId, name: "ТЕСТ · Филиал уведомлений", address: "Тестовый адрес" } });
    const group = await tx.trainingGroup.create({ data: { schoolId, branchId: branch.id, mainCoachId: coach.id, name: "ТЕСТ · Группа уведомлений", capacityLimit: 20 } });
    await tx.notificationSettings.create({ data: { schoolId, ...DEFAULT_NOTIFICATION_SETTINGS } });

    async function parent(name: string, permission?: string, userId?: string, active = true) {
      const p = await tx.parent.create({ data: { schoolId, fullName: name, comment: "Вымышленные локальные данные. Записи VK демонстрационные; реальной отправки не было." } });
      if (userId) await tx.parentAccount.create({ data: { schoolId, parentId: p.id, userId, status: active ? "ACTIVE" : "INVITED", activatedAt: active ? now : null } });
      if (permission) await tx.notificationContact.create({ data: { schoolId, parentId: p.id, vkUserId: `99999999${String(await tx.notificationContact.count({ where: { schoolId } }) + 1).padStart(4,"0")}`, confirmedAt: now, checkedAt: permission === "UNKNOWN" ? null : now, permission } });
      return p;
    }
    const family = await parent("ТЕСТ 01 · Семья Орловых", "ALLOWED", parentUser.id);
    const missing = await parent("ТЕСТ 02 · Семья без VK", undefined, otherParentUser.id);
    const timely = await parent("ТЕСТ 03 · Оплата вовремя", "UNKNOWN");
    const denied = await parent("ТЕСТ 04 · Сообщения запрещены", "DENIED");
    const invitedUser = await createUser("test_notify_invited", "PARENT", "ТЕСТ · Неактивированный кабинет");
    const invited = await parent("ТЕСТ 05 · Кабинет не активирован", "ALLOWED", invitedUser.id, false);
    const cancelled = await parent("ТЕСТ 06 · Отменённый счёт");

    const children = new Map<string, string>();
    async function invoice(p: Parent, number: string, amount: number, paid: number, dueOffset: number, status: InvoiceStatus, childName?: string) {
      let childId = children.get(childName ?? p.id);
      if (!childId) {
        const c = await tx.child.create({ data: { schoolId, parentId: p.id, currentGroupId: group.id, fullName: childName ?? `${p.fullName} · ребёнок`, adminComment: "Тест уведомлений" } });
        childId = c.id; children.set(childName ?? p.id, childId);
        await tx.childAttendancePlan.create({ data: { childId, effectiveFrom: periodStart, weekday: null } });
        await tx.childGroupMembership.create({ data: { childId, groupId: group.id, startDate: periodStart } });
      }
      const existingPeriods = await tx.subscription.count({ where: { childId } });
      const monthOffset = existingPeriods === 0 ? 0 : existingPeriods === 1 ? 1 : -1;
      const invoicePeriodStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + monthOffset, 1));
      const invoicePeriodEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + monthOffset + 1, 0));
      const subscription = await tx.subscription.create({ data: { schoolId, childId, periodStart: invoicePeriodStart, periodEnd: invoicePeriodEnd, plannedLessonsCount: 1, lessonPriceKopeks: amount, totalAmountKopeks: amount,
        paymentStatus: status === "PAID" ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : status === "DRAFT" ? "NOT_INVOICED" : "INVOICED", createdByUserId: admin.id, paymentStatusComment: "Демонстрационные начисления, не реальные расчёты." } });
      const i = await tx.invoice.create({ data: { schoolId, parentId: p.id, childId, subscriptionId: subscription.id, createdByUserId: admin.id, number, status, amountKopeks: amount, paidAmountKopeks: paid,
        dueDate: day(dueOffset), periodStart: invoicePeriodStart, periodEnd: invoicePeriodEnd, paidAt: status === "PAID" ? at(12) : null, cancelledAt: status === "CANCELLED" ? now : null } });
      await tx.lessonBalanceTransaction.create({ data: { schoolId, childId, subscriptionId: subscription.id, type: "SUBSCRIPTION_CREATED", balanceType: "LESSON_BALANCE", amount: 1, reason: "DEMO_NOTIFICATION_SEED", createdByUserId: admin.id, comment: "Тестовое начисление" } });
      await tx.child.update({ where: { id: childId }, data: { cachedLessonBalance: { increment: 1 } } });
      if (paid > 0) await tx.payment.create({ data: { schoolId, parentId: p.id, childId, subscriptionId: subscription.id, invoiceId: i.id, provider: "DEMO", providerPaymentId: `demo-${randomUUID()}`, status: "SUCCEEDED", amountKopeks: paid, paidAt: at(12) } });
      return i;
    }

    const a1 = await invoice(family, "DEMO-01-ПРОСРОЧКА", 450000, 0, -5, "ISSUED", "ТЕСТ · Миша Орлов");
    const a2 = await invoice(family, "DEMO-02-ЧАСТИЧНО", 280000, 100000, -2, "PARTIALLY_PAID", "ТЕСТ · Аня Орлова");
    const b = await invoice(missing, "DEMO-03-БЕЗ-VK", 230000, 0, -1, "ISSUED");
    const c1 = await invoice(timely, "DEMO-04-СРОК-СЕГОДНЯ", 180000, 0, 0, "ISSUED");
    const c2 = await invoice(timely, "DEMO-05-БУДУЩИЙ", 270000, 0, 3, "ISSUED");
    const c3 = await invoice(timely, "DEMO-06-ОПЛАЧЕН", 360000, 360000, -4, "PAID");
    const d = await invoice(denied, "DEMO-07-ЗАПРЕТ-VK", 190000, 0, -7, "ISSUED");
    const e = await invoice(invited, "DEMO-08-НЕТ-КАБИНЕТА", 350000, 0, -3, "ISSUED");
    const f1 = await invoice(cancelled, "DEMO-09-ОТМЕНЁН", 200000, 0, -5, "CANCELLED");
    const f2 = await invoice(cancelled, "DEMO-10-ЧЕРНОВИК", 100000, 0, -5, "DRAFT");

    async function delivery(p: Parent, invoices: Invoice[], status: NotificationStatus, hoursAgo: number, automatic = true) {
      const contact = await tx.notificationContact.findUnique({ where: { parentId: p.id } });
      const record = await tx.notificationDelivery.create({ data: { schoolId, parentId: p.id, status, automatic, dedupeKey: `demo:${randomUUID()}`,
        vkUserId: contact?.vkUserId ?? "999999999999", vkGroupId: "DEMO-NOT-A-REAL-GROUP",
        message: `[ДЕМО: реальной отправки не было]\n${reminderMessage(invoices)}`, paymentUrl: "http://localhost:3000/parent/payments", snapshotHash: invoicesHash(invoices),
        attempts: status === "RETRY" ? 1 : status === "FAILED" ? 4 : status === "SENT" ? 1 : 0,
        createdAt: at(hoursAgo), sentAt: status === "SENT" ? at(hoursAgo) : null,
        providerId: status === "SENT" ? `demo-not-sent-${randomUUID()}` : null,
        expiresAt: new Date(now.getTime() - 60000), nextAttemptAt: status === "RETRY" ? new Date(now.getTime() + 5 * 60000) : now,
        lockedUntil: status === "PROCESSING" ? new Date(now.getTime() + 120000) : null,
        error: status === "FAILED" ? "ДЕМО: VK недоступен для этого родителя (901)." : status === "RETRY" ? "ДЕМО: временная ошибка канала (6)." : status === "CANCELLED" ? "ДЕМО: счёт отменён администратором." : null,
        items: { create: invoices.map(i => ({ invoiceId: i.id })) }
      } });
      return { id: record.id, status, parentId: p.id };
    }
    const deliveries = [
      await delivery(family, [a1,a2], "SENT", 96), await delivery(family, [a1,a2], "QUEUED", 0.5, false),
      await delivery(missing, [b], "SENT", 96, false), await delivery(missing, [b], "RETRY", 0.25),
      await delivery(denied, [d], "FAILED", 1), await delivery(invited, [e], "PROCESSING", 0.1),
      await delivery(cancelled, [f1], "CANCELLED", 2)
    ];
    const task = await tx.task.create({ data: { schoolId, type: "MANUAL_TASK", priority: "HIGH", assigneeUserId: admin.id, childId: d.childId,
      relatedEntityType: "InvoiceReminder", relatedEntityId: d.id, title: "ТЕСТ · Связаться по оплате DEMO-07-ЗАПРЕТ-VK", description: "Демонстрационная задача после отказа VK. Реальных сообщений не было.", dueAt: now } });
    await tx.auditLog.create({ data: { schoolId, actorUserId: admin.id, action: "NOTIFICATION_DEMO_SEEDED", entityType: "School", entityId: schoolId, newValue: { demo: true, invoiceCount: 10, deliveryCount: 7 } } });
    return { schoolId, taskId: task.id, deliveries,
      scenarios: [
        { name: family.fullName, parentId: family.id, invoiceIds: [a1.id,a2.id], expected: "2 просроченных счёта; остаток 6300 ₽ (4500 + 1800); объединённый предпросмотр; очередь можно отменить." },
        { name: missing.fullName, parentId: missing.id, invoiceIds: [b.id], expected: "Просрочка 2300 ₽, привязки VK нет; в журнале есть повторная попытка." },
        { name: timely.fullName, parentId: timely.id, invoiceIds: [c1.id,c2.id,c3.id], expected: "Срок сегодня, будущий срок и полностью оплаченный счёт: сегодня ни один не просрочен." },
        { name: denied.fullName, parentId: denied.id, invoiceIds: [d.id], expected: "VK запрещён; просрочка 1900 ₽; ошибка в журнале и открытая задача." },
        { name: invited.fullName, parentId: invited.id, invoiceIds: [e.id], expected: "Кабинет ожидает активации; просрочка 3500 ₽; демонстрационный статус «Отправляется»." },
        { name: cancelled.fullName, parentId: cancelled.id, invoiceIds: [f1.id,f2.id], expected: "Отменённый счёт и черновик не просрочены; в журнале — отменённая отправка." }
      ]
    };
  }, { timeout: 60000 });

  const manifest = { ...data, createdAt: now.toISOString(), moscowDate: moscowKey(now), password,
    accounts: [
      { login: logins[0], role: "SUPER_ADMIN", purpose: "Проверка счетов, настроек, привязок, журнала и задач" },
      { login: logins[1], role: "PARENT", purpose: "Семья Орловых: два ребёнка, частичная оплата, собственная история" },
      { login: logins[2], role: "PARENT", purpose: "Другая семья: проверка изоляции истории" },
      { login: logins[3], role: "COACH", purpose: "Проверка запрета доступа к управлению уведомлениями" },
      { login: "test_notify_invited", role: "PARENT", purpose: "Кабинет INVITED: вход должен быть отклонён до активации" }
    ],
    links: { login: "http://localhost:3000/login", billing: "http://localhost:3000/admin/billing", notifications: "http://localhost:3000/admin/notifications", tasks: "http://localhost:3000/admin/operations", parentHistory: "http://localhost:3000/parent/notifications" },
    notes: ["Отдельная локальная школа; исходные данные не изменены.", "Реальная отправка выключена. Состояния VK и история имитированы, сообщения не отправлялись.", "Очередь и повторы демонстрационные: сами не переходят в успешное состояние. Можно проверять фильтры и отмену очереди.", "Для предпросмотра в Балансах нажать Напомнить у семьи Орловых; должно получиться 6300 ₽.", "Для проверки оплаты используйте ручную отметку оплаты в админке.", "Для одновременного входа родителем используйте отдельное приватное окно, чтобы не заменить сессию администратора.", "Повторный запуск скрипта не сбрасывает внесённые при тестировании изменения."]
  };
  mkdirSync(resolve(".local-backups"), { recursive: true });
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ created: true, schoolId: data.schoolId, manifestPath, accounts: manifest.accounts, password, counts: { parents: 6, invoices: 10, deliveries: 7, tasks: 1 } }, null, 2));
}

main().catch(error => { console.error(error instanceof Error ? error.message : "Не удалось подготовить демо."); process.exitCode = 1; })
  .finally(async () => { await db.$disconnect(); });
