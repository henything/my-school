import type { CurrentUser } from "@/server/auth/current-user";
import { writeAuditLog } from "@/server/audit/audit-service";
import { getPrisma } from "@/server/db/prisma";
import { ADMIN_ROLES, assertRole } from "@/server/rbac/rbac";
import { DEFAULT_NOTIFICATION_SETTINGS, notificationSettingsSchema, type NotificationSettingsInput } from "./settings";

export async function getNotificationSettings(user: CurrentUser) {
  assertRole(user, ADMIN_ROLES);
  const settings = await getPrisma().notificationSettings.findUnique({ where: { schoolId: user.schoolId } });
  return settings ? notificationSettingsSchema.parse(settingsValues(settings)) : { ...DEFAULT_NOTIFICATION_SETTINGS };
}

function settingsValues(settings: Omit<NotificationSettingsInput, "firstReminderBasis"> & { firstReminderBasis: string }) {
  return {
    enabled: settings.enabled, firstReminderDays: settings.firstReminderDays, firstReminderBasis: settings.firstReminderBasis,
    sendTime: settings.sendTime, repeatAfterDays: settings.repeatAfterDays,
    maxReminders: settings.maxReminders, createAdminTaskAfterLimit: settings.createAdminTaskAfterLimit
  };
}

export async function updateNotificationSettings(user: CurrentUser, input: unknown) {
  assertRole(user, ADMIN_ROLES);
  const values = notificationSettingsSchema.parse(input);
  return getPrisma().$transaction(async (tx) => {
    // Serialize updates per school, including the first save, so audit matches the saved change.
    await tx.$queryRaw`SELECT "id" FROM "schools" WHERE "id" = ${user.schoolId}::uuid FOR UPDATE`;
    const previous = await tx.notificationSettings.findUnique({ where: { schoolId: user.schoolId } });
    const automationStartsAt = values.enabled ? (previous?.enabled && previous.automationStartsAt ? previous.automationStartsAt : new Date()) : null;
    await tx.notificationSettings.upsert({
      where: { schoolId: user.schoolId },
      create: { schoolId: user.schoolId, ...values, automationStartsAt }, update: { ...values, automationStartsAt }
    });
    const changed = previous && Object.entries(values).some(([key, value]) => previous[key as keyof NotificationSettingsInput] !== value);
    if (!values.enabled || changed) await tx.notificationDelivery.updateMany({ where: { schoolId: user.schoolId, automatic: true, status: { in: ["QUEUED", "RETRY"] } }, data: { status: "CANCELLED", error: values.enabled ? "Изменены настройки уведомлений. Расписание будет рассчитано заново." : "Автоматические напоминания выключены." } });
    await writeAuditLog({
      schoolId: user.schoolId, actorUserId: user.id,
      action: "NOTIFICATION_SETTINGS_UPDATED", entityType: "School", entityId: user.schoolId,
      oldValue: previous ? settingsValues(previous) : { ...DEFAULT_NOTIFICATION_SETTINGS }, newValue: values
    }, tx);
    return values;
  });
}
