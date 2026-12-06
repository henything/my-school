import { describe, expect, it } from "vitest";
import { DEFAULT_NOTIFICATION_SETTINGS, notificationSettingsSchema } from "./settings";

describe("reminder settings validation", () => {
  it("starts disabled with the agreed policy", () => {
    expect(notificationSettingsSchema.parse(DEFAULT_NOTIFICATION_SETTINGS)).toEqual({
      enabled: false, firstReminderBasis: "OVERDUE", firstReminderDays: 1, sendTime: "11:00", repeatAfterDays: 3,
      maxReminders: 2, createAdminTaskAfterLimit: true
    });
  });
  it.each([
    { firstReminderDays: 0 }, { firstReminderDays: 1.5 }, { firstReminderDays: 31 },
    { repeatAfterDays: 0 }, { maxReminders: 0 }, { maxReminders: 11 },
    { sendTime: "24:00" }, { sendTime: "11:60" }, { sendTime: "9:00" },
    { firstReminderBasis: "CREATED" }, { enabled: "false" }, { schoolId: "another-school" }
  ])("rejects unsafe or invalid values %j", (change) => {
    expect(notificationSettingsSchema.safeParse({ ...DEFAULT_NOTIFICATION_SETTINGS, ...change }).success).toBe(false);
  });
});
