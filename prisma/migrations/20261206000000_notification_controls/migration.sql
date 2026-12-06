ALTER TABLE "notification_settings" ADD COLUMN "first_reminder_basis" TEXT NOT NULL DEFAULT 'OVERDUE';
ALTER TYPE "NotificationStatus" ADD VALUE 'SKIPPED';
