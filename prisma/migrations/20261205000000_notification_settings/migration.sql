CREATE TABLE "notification_settings" (
  "school_id" UUID NOT NULL PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "first_reminder_days" INTEGER NOT NULL DEFAULT 1 CHECK ("first_reminder_days" BETWEEN 1 AND 30),
  "send_time" TEXT NOT NULL DEFAULT '11:00' CHECK ("send_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "repeat_after_days" INTEGER NOT NULL DEFAULT 3 CHECK ("repeat_after_days" BETWEEN 1 AND 30),
  "max_reminders" INTEGER NOT NULL DEFAULT 2 CHECK ("max_reminders" BETWEEN 1 AND 10),
  "create_admin_task_after_limit" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "notification_settings_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
