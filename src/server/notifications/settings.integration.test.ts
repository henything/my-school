import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { DEFAULT_NOTIFICATION_SETTINGS } from "./settings";
import { getNotificationSettings, updateNotificationSettings } from "./settings-service";

describe.skipIf(!process.env.SBP_TEST_DATABASE_URL)("notification settings with PostgreSQL", () => {
  const schoolId = randomUUID();
  const otherSchoolId = randomUUID();
  const admin: CurrentUser = { id: randomUUID(), schoolId, login: randomUUID(), displayName: "Тест", role: "ADMIN" };
  beforeAll(async () => {
    await getPrisma().school.createMany({ data: [
      { id: schoolId, name: "Settings test", slug: randomUUID() },
      { id: otherSchoolId, name: "Other school", slug: randomUUID() }
    ] });
    await getPrisma().user.create({ data: { id: admin.id, schoolId, login: admin.login, displayName: admin.displayName, role: "ADMIN", passwordHash: "test-only" } });
  });
  afterAll(async () => {
    const prisma = getPrisma();
    await prisma.auditLog.deleteMany({ where: { schoolId } });
    await prisma.notificationSettings.deleteMany({ where: { schoolId: { in: [schoolId, otherSchoolId] } } });
    await prisma.user.delete({ where: { id: admin.id } });
    await prisma.school.deleteMany({ where: { id: { in: [schoolId, otherSchoolId] } } });
  });

  it("reads defaults without creating records, persists updates and scopes them to school", async () => {
    expect(await getNotificationSettings(admin)).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(await getPrisma().notificationSettings.findUnique({ where: { schoolId } })).toBeNull();
    const settings = { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: true, sendTime: "12:30", maxReminders: 3 };
    await updateNotificationSettings(admin, settings);
    expect(await getNotificationSettings(admin)).toEqual(settings);
    expect(await getNotificationSettings({ ...admin, schoolId: otherSchoolId })).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    const audit = await getPrisma().auditLog.findFirstOrThrow({ where: { schoolId, action: "NOTIFICATION_SETTINGS_UPDATED" } });
    expect(audit.actorUserId).toBe(admin.id);
    expect(audit.oldValue).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(audit.newValue).toEqual(settings);
    await updateNotificationSettings(admin, { ...settings, enabled: false });
    expect((await getNotificationSettings(admin)).enabled).toBe(false);
    expect(await getPrisma().notificationSettings.count({ where: { schoolId } })).toBe(1);
  });

  it("rejects parents, coaches and invalid updates without writes", async () => {
    const before = await getPrisma().auditLog.count({ where: { schoolId } });
    for (const role of ["PARENT", "COACH"] as const) {
      await expect(getNotificationSettings({ ...admin, role })).rejects.toThrow();
      await expect(updateNotificationSettings({ ...admin, role }, DEFAULT_NOTIFICATION_SETTINGS)).rejects.toThrow();
    }
    await expect(updateNotificationSettings(admin, { ...DEFAULT_NOTIFICATION_SETTINGS, firstReminderDays: 0 })).rejects.toThrow();
    expect(await getPrisma().auditLog.count({ where: { schoolId } })).toBe(before);
  });
});
