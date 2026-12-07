import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { writeAuditLog } from "@/server/audit/audit-service";
import { ADMIN_ROLES, assertRole } from "@/server/rbac/rbac";
import { vkProfileKey } from "@/lib/vk-profile";
import { checkVkPermission, resolveVkUser, vkConfiguration, VkError } from "./vk";
import { setTimeout as pause } from "node:timers/promises";

const ACTIVE = ["PREVIEW", "QUEUED", "RETRY", "PROCESSING"] as const;
export async function invalidateVkSource(tx: Prisma.TransactionClient, schoolId: string, parentId: string, previous: string | null, next: string | null) {
  let same = false;
  try { same = vkProfileKey(previous) === vkProfileKey(next); } catch { same = previous === next; }
  if (same) return;
  await tx.parent.update({ where: { id: parentId }, data: { vkSyncError: null, vkSyncAttemptedAt: null } });
  if (!next?.trim()) await tx.notificationContact.deleteMany({ where: { schoolId, parentId } });
  else await tx.notificationContact.updateMany({ where: { schoolId, parentId }, data: { permission: "UNKNOWN", checkedAt: null } });
  await tx.notificationDelivery.updateMany({ where: { schoolId, parentId, status: { in: [...ACTIVE] } }, data: { status: "CANCELLED", error: "Изменена ссылка VK в карточке родителя." } });
}

export type ContactSyncResult = { parentId: string; status: "SYNCED" | "SKIPPED" | "ERROR"; error?: string; permission?: string };

export async function syncParentVkContact(schoolId: string, parentId: string, actorUserId?: string, options: { allowManualRebind?: false } | { allowManualRebind: true; expectedProfileUrl: string | null } = {}): Promise<ContactSyncResult> {
  const db = getPrisma();
  const initial = await db.parent.findFirstOrThrow({ where: { id: parentId, schoolId }, include: { notificationContact: true } });
  if (options.allowManualRebind && initial.vkProfileUrl !== options.expectedProfileUrl) return { parentId, status: "SKIPPED", error: "Данные изменились. Проверьте актуальную ссылку и повторите сохранение." };
  let key: string | null = null;
  let resolvedId: string | null = null;
  let permission = "UNKNOWN";
  let checkedAt: Date | null = null;
  let failure: string | null = null;
  let temporaryPermissionError = false;
  try {
    key = vkProfileKey(initial.vkProfileUrl);
    if (key) {
      // The permanent ID is retained even if an unchanged vanity name is later reassigned.
      resolvedId = initial.notificationContact?.sourceProfileKey === key ? initial.notificationContact.vkUserId : await resolveVkUser(schoolId, `https://vk.com/${key}`);
      if (vkConfiguration(schoolId).configured) { permission = await checkVkPermission(schoolId, resolvedId) ? "ALLOWED" : "DENIED"; checkedAt = new Date(); }
    }
  } catch (error) {
    temporaryPermissionError = error instanceof VkError && error.retryable && Boolean(resolvedId && initial.notificationContact?.vkUserId === resolvedId && initial.notificationContact.sourceProfileKey === key);
    failure = error instanceof VkError ? error.message : error instanceof Error ? error.message : "Не удалось синхронизировать VK.";
  }
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "schools" WHERE "id" = ${schoolId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "parents" WHERE "id" = ${parentId}::uuid AND "school_id" = ${schoolId}::uuid FOR UPDATE`;
    const current = await tx.parent.findFirstOrThrow({ where: { id: parentId, schoolId }, include: { notificationContact: true } });
    if (current.vkProfileUrl !== initial.vkProfileUrl || current.notificationContact?.updatedAt.getTime() !== initial.notificationContact?.updatedAt.getTime()) return { parentId, status: "SKIPPED" };
    const previous = current.notificationContact;
    const inactiveParents = { OR: [{ archivedAt: { not: null } }, { mergedIntoParentId: { not: null } }] };
    await tx.notificationDelivery.updateMany({ where: { schoolId, parent: inactiveParents, status: { in: [...ACTIVE] } }, data: { status: "CANCELLED", error: "Карточка родителя архивирована или объединена." } });
    await tx.notificationContact.deleteMany({ where: { schoolId, parent: inactiveParents } });
    if (current.archivedAt || current.mergedIntoParentId) return { parentId, status: "SKIPPED" };
    if (!key && !failure) {
      if (previous?.sourceProfileKey) {
        await tx.notificationContact.delete({ where: { id: previous.id } });
        await tx.notificationDelivery.updateMany({ where: { schoolId, parentId, status: { in: [...ACTIVE] } }, data: { status: "CANCELLED", error: "Ссылка VK удалена." } });
      }
      await tx.parent.update({ where: { id: parentId }, data: { vkSyncError: null, vkSyncAttemptedAt: new Date() } });
      return { parentId, status: "SKIPPED" };
    }
    if (resolvedId && !failure) {
      const duplicate = await tx.notificationContact.findFirst({ where: { schoolId, vkUserId: resolvedId, parentId: { not: parentId } } });
      if (duplicate) failure = "Этот профиль VK уже связан с другим родителем. Проверьте карточки.";
      if (previous && !previous.sourceProfileKey && previous.vkUserId !== resolvedId && !options.allowManualRebind) failure = "Ссылка ведёт на другой профиль, чем сохранённая привязка. Проверьте адрес через «Изменить ссылку».";
    }
    if (failure || !resolvedId) {
      const error = failure ?? "Не удалось определить ID VK.";
      await tx.parent.update({ where: { id: parentId }, data: { vkSyncError: error, vkSyncAttemptedAt: new Date() } });
      if (!temporaryPermissionError) {
        if (previous) await tx.notificationContact.update({ where: { id: previous.id }, data: { permission: "UNKNOWN", checkedAt: null } });
        await tx.notificationDelivery.updateMany({ where: { schoolId, parentId, status: { in: [...ACTIVE] } }, data: { status: "CANCELLED", error: "Не удалось подтвердить актуальный профиль VK." } });
      }
      return { parentId, status: "ERROR", error };
    }
    const changed = Boolean(previous && (previous.vkUserId !== resolvedId || (previous.sourceProfileKey !== null && previous.sourceProfileKey !== key)));
    if (changed) await tx.notificationDelivery.updateMany({ where: { schoolId, parentId, status: { in: [...ACTIVE] } }, data: { status: "CANCELLED", error: "Обновлена привязка по ссылке VK." } });
    const values = { vkUserId: resolvedId, sourceProfileKey: key, permission, checkedAt };
    await tx.notificationContact.upsert({ where: { parentId }, create: { schoolId, parentId, ...values, confirmedAt: new Date() }, update: { ...values, ...(changed ? { confirmedAt: new Date() } : {}) } });
    await tx.parent.update({ where: { id: parentId }, data: { vkSyncError: null, vkSyncAttemptedAt: new Date() } });
    if (!previous || changed || previous.sourceProfileKey !== key) await writeAuditLog({ schoolId, actorUserId, action: "VK_CONTACT_SYNCED", entityType: "Parent", entityId: parentId,
      oldValue: previous ? { vkUserId: previous.vkUserId, sourceProfileKey: previous.sourceProfileKey } : undefined,
      newValue: { vkUserId: resolvedId, sourceProfileKey: key, permission } }, tx);
    return { parentId, status: "SYNCED", permission };
  }, { timeout: 30000 });
}

export async function syncVkContactBatch(user: CurrentUser, afterId?: string) {
  assertRole(user, ADMIN_ROLES);
  return syncSavedVkContactPage(user.schoolId, afterId, { actorUserId: user.id });
}

export async function syncSavedVkContactPage(schoolId: string, afterId?: string, options: { onlyStale?: boolean; actorUserId?: string; pauseMs?: number } = {}) {
  // Small automatic pages fit the HTTP timeout even when VK is unavailable.
  const limit = options.onlyStale ? 3 : 25;
  const parents = await getPrisma().parent.findMany({ where: { schoolId, archivedAt: null, mergedIntoParentId: null,
    OR: [{ vkProfileUrl: { not: null } }, { notificationContact: { sourceProfileKey: { not: null } } }],
    ...(afterId ? { id: { gt: afterId } } : {}),
    ...(options.onlyStale ? { AND: [{ OR: [{ vkSyncAttemptedAt: null }, { vkSyncAttemptedAt: { lt: new Date(Date.now() - 10 * 60000) } }] }] } : {})
  }, orderBy: { id: "asc" }, take: limit });
  const results: ContactSyncResult[] = [];
  for (const parent of parents) {
    results.push(await syncParentVkContact(schoolId, parent.id, options.actorUserId));
    if (options.pauseMs) await pause(options.pauseMs);
  }
  return { results, nextCursor: parents.length === limit ? parents.at(-1)!.id : null };
}

export async function syncVkContactsInBackground(schoolId: string) {
  if (!vkConfiguration(schoolId).configured) return;
  const parents = await getPrisma().parent.findMany({ where: { schoolId, archivedAt: null, mergedIntoParentId: null, OR: [{ vkProfileUrl: { not: null } }, { notificationContact: { sourceProfileKey: { not: null } } }],
    AND: [{ OR: [{ vkSyncAttemptedAt: null }, { vkSyncAttemptedAt: { lt: new Date(Date.now() - 10 * 60000) } }] }] }, orderBy: [{ vkSyncAttemptedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }], take: 10 });
  for (const parent of parents) await syncParentVkContact(schoolId, parent.id);
}
