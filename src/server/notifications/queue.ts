import { PAYMENT_CHECK_ERROR, reconcilePendingInvoicePayments } from "@/server/payments/payment-service";
import { getInvoiceState } from "@/lib/invoice-state";
import { contactMatchesProfile } from "@/lib/vk-profile";
import { syncVkContactsInBackground } from "./contact-sync";
import { Prisma } from "@/generated/prisma/client";
import type { Invoice } from "@/generated/prisma/client";
import { getPrisma } from "@/server/db/prisma";
import { writeAuditLog } from "@/server/audit/audit-service";
import { createTaskIfNotExists } from "@/server/tasks/task-service";
import { ACTIVE_DELIVERY_STATUSES, lockNotificationParent, lockNotificationSchool } from "./reminder-service";
import { dayDifference, invoicesHash, moscowKey, nextMoscowMidnight, overdueInvoices, paymentUrl, reminderMessage } from "./reminder-rules";
import { checkVkPermission, sendVkReminder, VkError, vkConfiguration } from "./vk";

const MAX_ATTEMPTS = 4;
async function adminTask(tx: Prisma.TransactionClient, schoolId: string, invoice: Invoice, description: string) {
  const assignee = await tx.user.findFirst({ where: { schoolId, status: "ACTIVE", role: { in: ["ADMIN", "SUPER_ADMIN"] } }, orderBy: [{ role: "asc" }, { createdAt: "asc" }] });
  await createTaskIfNotExists(tx, { schoolId, type: "MANUAL_TASK", priority: "HIGH", assigneeUserId: assignee?.id,
    relatedEntityType: "InvoiceReminder", relatedEntityId: invoice.id, childId: invoice.childId,
    title: `Связаться по оплате счёта ${invoice.number}`, description });
}

export async function planAutomaticReminders(schoolId: string, now = new Date()) {
  // A deployment switch and school-specific credentials must both be enabled.
  if (!vkConfiguration(schoolId).deliveryEnabled) return { queued: 0 };
  return getPrisma().$transaction(async tx => {
    await lockNotificationSchool(tx, schoolId);
    const settings = await tx.notificationSettings.findUnique({ where: { schoolId } });
    const tasks = await tx.task.findMany({ where: { schoolId, relatedEntityType: "InvoiceReminder", status: { in: ["OPEN", "IN_PROGRESS"] } } });
    for (const task of tasks) {
      const invoice = task.relatedEntityId ? await tx.invoice.findFirst({ where: { id: task.relatedEntityId, schoolId } }) : null;
      if (invoice && !overdueInvoices([invoice], now).length) {
        await tx.task.update({ where: { id: task.id }, data: { status: "CLOSED", closedAt: now, closedComment: "Счёт больше не просрочен." } });
        await writeAuditLog({ schoolId, action: "REMINDER_TASK_CLOSED", entityType: "Task", entityId: task.id }, tx);
      }
    }
    if (!settings?.enabled || !settings.automationStartsAt) return { queued: 0 };
    const time = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
    if (time < settings.sendTime) return { queued: 0 };
    const parents = await tx.parent.findMany({ where: { schoolId, archivedAt: null, mergedIntoParentId: null, invoices: { some: { awaitingTrialSignature: false, status: { notIn: ["DRAFT", "CANCELLED", "PAID"] }, OR: [{ paymentDeadlineAt: { gte: new Date(`${moscowKey(settings.automationStartsAt)}T00:00:00+03:00`), lte: now } }, { paymentDeadlineAt: null, dueDate: { gte: new Date(moscowKey(settings.automationStartsAt)), lt: new Date(moscowKey(now)) } }] } } },
      include: { notificationContact: true, account: true, invoices: true } });
    let queued = 0;
    for (const parent of parents) {
      if (await tx.notificationDelivery.count({ where: { schoolId, parentId: parent.id, status: { in: [...ACTIVE_DELIVERY_STATUSES] } } })) continue;
      const last = await tx.notificationDelivery.findFirst({ where: { schoolId, parentId: parent.id, status: { in: ["SENT", "FAILED"] } }, orderBy: { updatedAt: "desc" } });
      // Failed deliveries need a human check; do not generate fresh automatic retries forever.
      if (last?.status === "FAILED") continue;
      if (last?.sentAt && now.getTime() - last.sentAt.getTime() < settings.repeatAfterDays * 86400000) continue;
      const candidates = overdueInvoices(parent.invoices, now).filter(i => (i.paymentDeadlineAt ? i.paymentDeadlineAt >= new Date(`${moscowKey(settings.automationStartsAt!)}T00:00:00+03:00`) : i.dueDate >= new Date(moscowKey(settings.automationStartsAt!))));
      const eligible: Invoice[] = [];
      for (const invoice of candidates) {
        if ((settings.firstReminderBasis === "ISSUED" ? dayDifference(now, invoice.issuedAt) : getInvoiceState(invoice, now).overdueDays) < settings.firstReminderDays) continue;
        const count = await tx.notificationItem.count({ where: { invoiceId: invoice.id, delivery: { schoolId, automatic: true, status: "SENT" } } });
        if (count >= settings.maxReminders) {
          if (settings.createAdminTaskAfterLimit) await adminTask(tx, schoolId, invoice, "Лимит автоматических напоминаний исчерпан, задолженность осталась.");
          continue;
        }
        eligible.push(invoice);
      }
      if (!eligible.length) continue;
      const contact = parent.notificationContact;
      const blockedReason = !contact ? "Не задан профиль VK родителя."
        : !contactMatchesProfile(parent.vkProfileUrl, contact) ? "Ссылка VK изменилась: требуется синхронизация."
        : contact.permission === "DENIED" ? "Родителю недоступны сообщения сообщества VK."
        : contact.permission !== "ALLOWED" ? "Разрешение на сообщения VK ещё не подтверждено."
        : parent.account?.status !== "ACTIVE" ? "Родительский кабинет не активирован." : null;
      if (blockedReason) {
        for (const invoice of eligible) await adminTask(tx, schoolId, invoice, blockedReason);
        // One diagnostic row per family/day; retry planning once the binding is fixed.
        const skipKey = `skip:${schoolId}:${parent.id}:${moscowKey(now)}`;
        await tx.notificationDelivery.upsert({ where: { dedupeKey: skipKey }, update: { error: blockedReason }, create: {
          schoolId, parentId: parent.id, status: "SKIPPED", automatic: true, dedupeKey: skipKey,
          vkUserId: contact?.vkUserId ?? "", vkGroupId: vkConfiguration(schoolId).groupId,
          message: "", paymentUrl: paymentUrl(), snapshotHash: invoicesHash(eligible), error: blockedReason,
          nextAttemptAt: now, expiresAt: nextMoscowMidnight(now), items: { create: eligible.map(i => ({ invoiceId: i.id })) }
        } });
        continue;
      }
      const dedupeKey = `auto:${schoolId}:${parent.id}:${moscowKey(now)}:${settings.updatedAt.toISOString()}`;
      if (await tx.notificationDelivery.findUnique({ where: { dedupeKey } })) continue;
      let message: string;
      try { message = reminderMessage(eligible); }
      catch { for (const invoice of eligible) await adminTask(tx, schoolId, invoice, "Не удалось подготовить сообщение: слишком много счетов."); continue; }
      await tx.notificationDelivery.create({ data: {
        schoolId, parentId: parent.id, status: "QUEUED", automatic: true, dedupeKey, vkUserId: contact!.vkUserId,
        vkGroupId: vkConfiguration(schoolId).groupId, message, paymentUrl: paymentUrl(), snapshotHash: invoicesHash(eligible),
        nextAttemptAt: now, expiresAt: nextMoscowMidnight(now), items: { create: eligible.map(i => ({ invoiceId: i.id })) }
      } });
      queued++;
    }
    return { queued };
  }, { timeout: 30000 });
}

async function claim(schoolId: string, now: Date) {
  return getPrisma().$transaction(async tx => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "notification_deliveries"
      WHERE "school_id" = ${schoolId}::uuid AND
      (("status" IN ('QUEUED', 'RETRY') AND "next_attempt_at" <= ${now}) OR
       ("status" = 'PROCESSING' AND "locked_until" <= ${now}))
      ORDER BY "next_attempt_at" ASC LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!rows.length) return null;
    return tx.notificationDelivery.update({ where: { id: rows[0].id }, data: { status: "PROCESSING", lockedUntil: new Date(now.getTime() + 120000) } });
  });
}

export async function processNotificationQueue(schoolId: string, now = new Date(), limit = 20) {
  if (!vkConfiguration(schoolId).deliveryEnabled) return { processed: 0 };
  let processed = 0;
  for (let index = 0; index < limit; index++) {
    const claimed = await claim(schoolId, now);
    if (!claimed) break;
    if ((await reconcilePendingInvoicePayments(schoolId, claimed.parentId)).has(claimed.parentId)) {
      await getPrisma().notificationDelivery.updateMany({ where: { id: claimed.id, status: "PROCESSING", lockedUntil: claimed.lockedUntil },
        data: { status: "RETRY", error: PAYMENT_CHECK_ERROR, lockedUntil: null, nextAttemptAt: new Date(now.getTime() + 5 * 60000) } });
      processed++;
      continue;
    }
    await getPrisma().$transaction(async tx => {
      // Only this parent's binding is held during the external request. Other
      // families and school settings remain available while VK is responding.
      await lockNotificationParent(tx, schoolId, claimed.parentId);
      const d = await tx.notificationDelivery.findUniqueOrThrow({ where: { id: claimed.id }, include: { items: { include: { invoice: true } }, parent: { include: { notificationContact: true, account: true } } } });
      if (d.status !== "PROCESSING") return;
      const ids = d.items.map(i => i.invoiceId).sort();
      if (ids.length) await tx.$queryRaw`SELECT "id" FROM "invoices" WHERE "id" IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY "id" FOR UPDATE`;
      const invoices = await tx.invoice.findMany({ where: { id: { in: ids }, schoolId, parentId: d.parentId } });
      const settings = await tx.notificationSettings.findUnique({ where: { schoolId } });
      const contact = d.parent.notificationContact;
      let cancelReason: string | null = null;
      if (!vkConfiguration(schoolId).deliveryEnabled) cancelReason = "Отправка выключена на сервере.";
      else if (d.automatic && !settings?.enabled) cancelReason = "Автоматические напоминания выключены.";
      else if (d.expiresAt <= now) cancelReason = "Сообщение устарело.";
      else if (d.parent.archivedAt || d.parent.mergedIntoParentId || !contact || !contactMatchesProfile(d.parent.vkProfileUrl, contact) || contact.vkUserId !== d.vkUserId || contact.permission !== "ALLOWED" || d.vkGroupId !== vkConfiguration(schoolId).groupId || d.parent.account?.status !== "ACTIVE") cancelReason = "Изменена привязка или доступ родителя.";
      else if (!ids.length || invoices.length !== ids.length || overdueInvoices(invoices, now).length !== ids.length || invoicesHash(invoices) !== d.snapshotHash) cancelReason = "Счета изменились, оплачены или срок перенесён. Нужен новый текст.";
      // Recovered ambiguous sends retain the same destination, exact text and random_id.
      if (cancelReason) { await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: "CANCELLED", error: cancelReason, lockedUntil: null } }); return; }
      let providerId: string;
      try {
        if (!(await checkVkPermission(schoolId, d.vkUserId))) throw new VkError(901, false);
        providerId = await sendVkReminder(schoolId, { userId: d.vkUserId, randomId: d.randomId, message: d.message, paymentUrl: d.paymentUrl });
      } catch (error) {
        const attempts = d.attempts + 1;
        const retry = error instanceof VkError && error.retryable && attempts < MAX_ATTEMPTS;
        const message = error instanceof VkError ? error.message : "Не удалось выполнить отправку. Проверьте подключение VK.";
        await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: retry ? "RETRY" : "FAILED", attempts, error: message, lockedUntil: null, nextAttemptAt: new Date(now.getTime() + Math.min(60, 2 ** attempts) * 60000) } });
        if (error instanceof VkError && [900, 901, 902].includes(error.code)) await tx.notificationContact.update({ where: { id: contact!.id }, data: { permission: "DENIED", checkedAt: now } });
        if (!retry) for (const invoice of invoices) await adminTask(tx, schoolId, invoice, message);
        return;
      }
      // Database failures after provider acceptance must roll back, leaving the same
      // frozen delivery recoverable; never generate a new provider random_id.
      await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: "SENT", sentAt: now, providerId, attempts: { increment: 1 }, lockedUntil: null, error: null } });
      await tx.notificationContact.update({ where: { id: contact!.id }, data: { permission: "ALLOWED", checkedAt: now } });
    }, { timeout: 30000 });
    processed++;
  }
  return { processed };
}

export async function runNotifications(schoolId: string, now = new Date()) {
  await syncVkContactsInBackground(schoolId);
  const planned = await planAutomaticReminders(schoolId, now);
  const sent = await processNotificationQueue(schoolId, now, 2);
  return { ...planned, ...sent };
}
