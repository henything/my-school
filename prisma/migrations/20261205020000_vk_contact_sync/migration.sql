-- AlterTable
ALTER TABLE "parents" ADD COLUMN     "vk_sync_attempted_at" TIMESTAMP(3),
ADD COLUMN     "vk_sync_error" TEXT;

-- AlterTable
ALTER TABLE "notification_contacts" ADD COLUMN     "source_profile_key" TEXT;
