ALTER TABLE "trial_test_journeys" ADD COLUMN "billing_confirmed_at" TIMESTAMP(3);
ALTER TABLE "invoices"
    ADD COLUMN "awaiting_trial_signature" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "payment_deadline_at" TIMESTAMP(3);
