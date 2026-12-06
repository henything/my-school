-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PREVIEW', 'QUEUED', 'PROCESSING', 'RETRY', 'SENT', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "notification_settings" ADD COLUMN     "automation_starts_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "notification_contacts" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "parent_id" UUID NOT NULL,
    "vk_user_id" TEXT NOT NULL,
    "confirmed_at" TIMESTAMP(3) NOT NULL,
    "permission" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "checked_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "parent_id" UUID NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PREVIEW',
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "dedupe_key" TEXT NOT NULL,
    "random_id" SERIAL NOT NULL,
    "vk_user_id" TEXT NOT NULL,
    "vk_group_id" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "payment_url" TEXT NOT NULL,
    "snapshot_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "sent_at" TIMESTAMP(3),
    "provider_id" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_items" (
    "delivery_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,

    CONSTRAINT "notification_items_pkey" PRIMARY KEY ("delivery_id","invoice_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_contacts_parent_id_key" ON "notification_contacts"("parent_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_contacts_school_id_vk_user_id_key" ON "notification_contacts"("school_id", "vk_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_dedupe_key_key" ON "notification_deliveries"("dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_random_id_key" ON "notification_deliveries"("random_id");

-- CreateIndex
CREATE INDEX "notification_deliveries_school_id_status_next_attempt_at_idx" ON "notification_deliveries"("school_id", "status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_parent_id_sent_at_idx" ON "notification_deliveries"("parent_id", "sent_at");

-- CreateIndex
CREATE INDEX "notification_items_invoice_id_idx" ON "notification_items"("invoice_id");

-- AddForeignKey
ALTER TABLE "notification_contacts" ADD CONSTRAINT "notification_contacts_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_contacts" ADD CONSTRAINT "notification_contacts_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "parents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "parents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_items" ADD CONSTRAINT "notification_items_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_items" ADD CONSTRAINT "notification_items_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
