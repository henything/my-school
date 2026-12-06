import { z } from "zod";

export const DEFAULT_NOTIFICATION_SETTINGS = {
  enabled: false,
  firstReminderDays: 1,
  firstReminderBasis: "OVERDUE" as "OVERDUE" | "ISSUED",
  sendTime: "11:00",
  repeatAfterDays: 3,
  maxReminders: 2,
  createAdminTaskAfterLimit: true
};

export const notificationSettingsSchema = z.object({
  enabled: z.boolean(),
  firstReminderBasis: z.enum(["OVERDUE", "ISSUED"]).default("OVERDUE"),
  firstReminderDays: z.number().int().min(1).max(30),
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Укажите время в формате ЧЧ:ММ."),
  repeatAfterDays: z.number().int().min(1).max(30),
  maxReminders: z.number().int().min(1).max(10),
  createAdminTaskAfterLimit: z.boolean()
}).strict();

export type NotificationSettingsInput = z.infer<typeof notificationSettingsSchema>;
