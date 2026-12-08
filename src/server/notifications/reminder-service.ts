import { PAYMENT_CHECK_ERROR, reconcilePendingInvoicePayments } from "@/server/payments/payment-service";
import { contactMatchesProfile } from "@/lib/vk-profile";
import { syncParentVkContact } from "./contact-sync";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { writeAuditLog } from "@/server/audit/audit-service";
import { getPrisma } from "@/server/db/prisma";
import { ADMIN_ROLES, assertRole } from "@/server/rbac/rbac";
import { DEFAULT_NOTIFICATION_SETTINGS } from "./settings";
import { invoicesHash, nextMoscowMidnight, overdueInvoices, paymentUrl, reminderMessage } from "./reminder-rules";
import { checkVkPermission, resolveVkUser, vkConfiguration } from "./vk";

export const ACTIVE_DELIVERY_STATUSES = ["QUEUED", "PROCESSING", "RETRY"] as const;
export async function lockNotificationSchool(tx: Prisma.TransactionClient, schoolId: string) {
  await tx.$queryRaw`SELECT "id" FROM "schools" WHERE "id" = ${schoolId}::uuid FOR UPDATE`;
}
export async function lockNotificationParent(tx: Prisma.TransactionClient, schoolId: string, parentId: string) {
  await tx.$queryRaw`SELECT "id" FROM "parents" WHERE "id" = ${parentId}::uuid AND "school_id" = ${schoolId}::uuid FOR UPDATE`;
}
export function serializeDelivery(d: { id: string; parentId: string; status: string; message: string; paymentUrl: string; automatic: boolean; attempts: number; error: string | null; createdAt: Date; sentAt: Date | null; nextAttemptAt: Date }) {
  return { id: d.id, parentId: d.parentId, status: d.status, message: d.message, paymentUrl: d.paymentUrl, automatic: d.automatic,
    attempts: d.attempts, error: d.error, createdAt: d.createdAt.toISOString(), sentAt: d.sentAt?.toISOString() ?? null, nextAttemptAt: d.nextAttemptAt.toISOString() };
}

export async function saveNotificationContact(user: CurrentUser, parentId: string, input: unknown) {
  assertRole(user, ADMIN_ROLES);
  const parsed = z.object({ vkUserId: z.string().regex(/^[1-9]\d{0,11}$/, "Укажите числовой ID личного профиля VK."), identityConfirmed: z.literal(true) }).strict().parse(input);
  return getPrisma().$transaction(async tx => {
    await lockNotificationSchool(tx, user.schoolId);
    await lockNotificationParent(tx, user.schoolId, parentId);
    await tx.parent.findFirstOrThrow({ where: { id: parentId, schoolId: user.schoolId } });
    const duplicate = await tx.notificationContact.findFirst({ where: { schoolId: user.schoolId, vkUserId: parsed.vkUserId, parentId: { not: parentId } } });
    if (duplicate) throw new Error("Этот профиль VK уже связан с другим родителем. Проверьте карточки.");
    await tx.notificationDelivery.updateMany({ where: { schoolId: user.schoolId, parentId, status: { in: ["PREVIEW", ...ACTIVE_DELIVERY_STATUSES] } }, data: { status: "CANCELLED", error: "Изменена привязка VK." } });
    const previous = await tx.notificationContact.findUnique({ where: { parentId } });
    await tx.parent.update({ where: { id: parentId }, data: { vkProfileUrl: `https://vk.com/id${parsed.vkUserId}`, vkSyncError: null, vkSyncAttemptedAt: null } });
    const data = { vkUserId: parsed.vkUserId, sourceProfileKey: `id${parsed.vkUserId}`, confirmedAt: new Date(), permission: "UNKNOWN", checkedAt: null };
    const contact = await tx.notificationContact.upsert({ where: { parentId }, create: { schoolId: user.schoolId, parentId, ...data }, update: data });
    await writeAuditLog({ schoolId: user.schoolId, actorUserId: user.id, action: "NOTIFICATION_CONTACT_UPDATED", entityType: "Parent", entityId: parentId,
      oldValue: previous ? { vkUserId: previous.vkUserId } : undefined, newValue: { vkUserId: contact.vkUserId } }, tx);
    return { vkUserId: contact.vkUserId, permission: contact.permission };
  }, { timeout: 30000 });
}

export async function verifyNotificationContact(user: CurrentUser, parentId: string) {
  assertRole(user, ADMIN_ROLES);
  const parent = await getPrisma().parent.findFirstOrThrow({ where: { id: parentId, schoolId: user.schoolId } });
  if (parent.vkProfileUrl) {
    const result = await syncParentVkContact(user.schoolId, parentId, user.id);
    if (result.status === "ERROR") throw new Error(result.error);
  }
  const contact = await getPrisma().notificationContact.findFirstOrThrow({ where: { schoolId: user.schoolId, parentId } });
  const allowed = await checkVkPermission(user.schoolId, contact.vkUserId);
  const result = await getPrisma().notificationContact.updateMany({ where: { id: contact.id, updatedAt: contact.updatedAt }, data: { permission: allowed ? "ALLOWED" : "DENIED", checkedAt: new Date() } });
  if (!result.count) throw new Error("Привязка изменилась. Повторите проверку.");
  return { allowed };
}

export async function resolveNotificationContact(user: CurrentUser, parentId: string) {
  assertRole(user, ADMIN_ROLES);
  const parent = await getPrisma().parent.findFirstOrThrow({ where: { id: parentId, schoolId: user.schoolId } });
  if (!parent.vkProfileUrl) throw new Error("В карточке родителя нет ссылки на VK.");
  return { vkUserId: await resolveVkUser(user.schoolId, parent.vkProfileUrl) };
}

export async function reminderPreview(user: CurrentUser, parentId: string, now = new Date()) {
  assertRole(user, ADMIN_ROLES);
  if ((await reconcilePendingInvoicePayments(user.schoolId, parentId)).has(parentId)) throw new Error(PAYMENT_CHECK_ERROR);
  await syncParentVkContact(user.schoolId, parentId, user.id);
  return getPrisma().$transaction(async tx => {
    await lockNotificationSchool(tx, user.schoolId);
    const parent = await tx.parent.findFirstOrThrow({ where: { id: parentId, schoolId: user.schoolId, archivedAt: null, mergedIntoParentId: null }, include: { invoices: true, notificationContact: true, account: true } });
    const invoices = overdueInvoices(parent.invoices, now);
    if (!invoices.length) throw new Error("У родителя нет просроченных счетов с неоплаченным остатком.");
    const message = reminderMessage(invoices);
    const url = paymentUrl();
    const contact = parent.notificationContact;
    const config = vkConfiguration(user.schoolId);
    const blockedReason = parent.vkSyncError ?? (!contact ? "Сначала сохраните ссылку VK в карточке родителя и синхронизируйте её."
      : !contactMatchesProfile(parent.vkProfileUrl, contact) ? "Ссылка VK изменилась. Синхронизируйте профиль."
      : contact.permission !== "ALLOWED" ? "Проверьте разрешение на сообщения VK в карточке родителя."
      : parent.account?.status !== "ACTIVE" ? "Сначала активируйте родительский кабинет."
      : !config.deliveryEnabled ? "Отправка VK не включена на сервере. Текст доступен для проверки." : null);
    if (blockedReason) return { id: null, message, paymentUrl: url, blockedReason };
    const delivery = await tx.notificationDelivery.create({ data: {
      schoolId: user.schoolId, parentId, dedupeKey: randomUUID(), vkUserId: contact!.vkUserId, vkGroupId: config.groupId,
      message, paymentUrl: url, snapshotHash: invoicesHash(invoices), expiresAt: new Date(now.getTime() + 10 * 60000),
      items: { create: invoices.map(i => ({ invoiceId: i.id })) }
    } });
    return { id: delivery.id, message, paymentUrl: url, blockedReason: null };
  });
}

export async function confirmReminder(user: CurrentUser, deliveryId: string, now = new Date()) {
  assertRole(user, ADMIN_ROLES);
  const delivery = await getPrisma().notificationDelivery.findFirstOrThrow({ where: { id: deliveryId, schoolId: user.schoolId }, select: { parentId: true } });
  if ((await reconcilePendingInvoicePayments(user.schoolId, delivery.parentId)).has(delivery.parentId)) throw new Error(PAYMENT_CHECK_ERROR);
  if (!vkConfiguration(user.schoolId).deliveryEnabled) throw new Error("Отправка VK выключена на сервере.");
  return getPrisma().$transaction(async tx => {
    await lockNotificationSchool(tx, user.schoolId);
    const d = await tx.notificationDelivery.findFirstOrThrow({ where: { id: deliveryId, schoolId: user.schoolId }, include: { items: { include: { invoice: true } }, parent: { include: { notificationContact: true, account: true } } } });
    if ((["QUEUED", "PROCESSING", "RETRY", "SENT"] as string[]).includes(d.status)) return serializeDelivery(d);
    if (d.status !== "PREVIEW" || d.expiresAt <= now) throw new Error("Предпросмотр устарел. Сформируйте его заново.");
    const invoices = d.items.map(i => i.invoice);
    if (overdueInvoices(invoices, now).length !== invoices.length || invoicesHash(invoices) !== d.snapshotHash) throw new Error("Счета изменились. Сформируйте новый предпросмотр.");
    const contact = d.parent.notificationContact;
    if (d.parent.archivedAt || d.parent.mergedIntoParentId || !contact || !contactMatchesProfile(d.parent.vkProfileUrl, contact) || d.parent.vkSyncError || contact.vkUserId !== d.vkUserId || contact.permission !== "ALLOWED" || d.parent.account?.status !== "ACTIVE" || d.vkGroupId !== vkConfiguration(user.schoolId).groupId) throw new Error("Проверьте привязку VK и доступ родителя к кабинету.");
    const pending = await tx.notificationDelivery.count({ where: { schoolId: user.schoolId, parentId: d.parentId, status: { in: [...ACTIVE_DELIVERY_STATUSES] } } });
    if (pending) throw new Error("Напоминание этому родителю уже ожидает отправки.");
    const settings = await tx.notificationSettings.findUnique({ where: { schoolId: user.schoolId } }) ?? DEFAULT_NOTIFICATION_SETTINGS;
    const last = await tx.notificationDelivery.findFirst({ where: { schoolId: user.schoolId, parentId: d.parentId, status: "SENT" }, orderBy: { sentAt: "desc" } });
    if (last?.sentAt && now.getTime() - last.sentAt.getTime() < settings.repeatAfterDays * 86400000) throw new Error("После предыдущего напоминания ещё не прошёл установленный интервал.");
    const saved = await tx.notificationDelivery.update({ where: { id: d.id }, data: { status: "QUEUED", nextAttemptAt: now, expiresAt: nextMoscowMidnight(now) } });
    await writeAuditLog({ schoolId: user.schoolId, actorUserId: user.id, action: "REMINDER_QUEUED", entityType: "NotificationDelivery", entityId: d.id }, tx);
    return serializeDelivery(saved);
  });
}

export async function cancelReminder(user: CurrentUser, id: string) {
  assertRole(user, ADMIN_ROLES);
  return getPrisma().$transaction(async tx => {
    await lockNotificationSchool(tx, user.schoolId);
    const result = await tx.notificationDelivery.updateMany({ where: { id, schoolId: user.schoolId, status: { in: ["PREVIEW", "QUEUED", "RETRY"] } }, data: { status: "CANCELLED", error: "Отменено администратором." } });
    if (!result.count) throw new Error("Это напоминание уже отправляется или завершено.");
    await writeAuditLog({ schoolId: user.schoolId, actorUserId: user.id, action: "REMINDER_CANCELLED", entityType: "NotificationDelivery", entityId: id }, tx);
  });
}

export async function notificationOverview(user: CurrentUser, parentId?: string) {
  assertRole(user, ADMIN_ROLES);
  const blockedParents = await reconcilePendingInvoicePayments(user.schoolId, parentId);
  const parents = await getPrisma().parent.findMany({ where: { schoolId: user.schoolId, archivedAt: null, mergedIntoParentId: null, ...(parentId ? { id: parentId } : {}) }, include: { notificationContact: true, invoices: true, account: { select: { status: true } } }, orderBy: { fullName: "asc" } });
  const history = await getPrisma().notificationDelivery.findMany({ where: { schoolId: user.schoolId, ...(parentId ? { parentId } : {}), status: { not: "PREVIEW" } }, include: { parent: { select: { fullName: true } }, items: { include: { invoice: { select: { number: true } } } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 });
  const now = new Date();
  return {
    connection: vkConfiguration(user.schoolId),
    parents: parents.map(p => ({ id: p.id, fullName: p.fullName, vkProfileUrl: p.vkProfileUrl, vkSyncError: p.vkSyncError, vkSyncAttemptedAt: p.vkSyncAttemptedAt?.toISOString() ?? null, accountActive: p.account?.status === "ACTIVE",
      overdueCount: overdueInvoices(p.invoices, now).length,
      paymentCheckError: blockedParents.has(p.id) ? PAYMENT_CHECK_ERROR : null,
      contact: p.notificationContact ? { vkUserId: p.notificationContact.vkUserId, sourceProfileKey: p.notificationContact.sourceProfileKey, permission: p.notificationContact.permission, confirmedAt: p.notificationContact.confirmedAt.toISOString() } : null })),
    history: history.map(d => ({ ...serializeDelivery(d), parentName: d.parent.fullName, invoiceNumbers: d.items.map(i => i.invoice.number) }))
  };
}
