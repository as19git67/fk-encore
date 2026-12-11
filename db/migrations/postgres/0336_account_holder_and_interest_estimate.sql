-- Accounts without FinTS in the exemption-order forecast
-- (documentation/plans/freistellungsauftraege.md, #1549): who holds an
-- account (self, spouse, joint — seen from the user who set it), the bank
-- of an account without a bank connection, and the interest expected for a
-- year entered by hand instead of balance and rate. `holder = 'joint'`
-- replaces the `joint_account` flag of migration 0335.

ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "holder" text;
--> statement-breakpoint
ALTER TABLE "finance_account" DROP CONSTRAINT IF EXISTS "finance_account_holder_check";
--> statement-breakpoint
ALTER TABLE "finance_account" ADD CONSTRAINT "finance_account_holder_check" CHECK ("holder" IS NULL OR "holder" IN ('self', 'spouse', 'joint'));
--> statement-breakpoint
ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "holder_set_by" integer REFERENCES "users"("id") ON DELETE SET NULL;
--> statement-breakpoint
UPDATE "finance_account" SET "holder" = 'joint' WHERE "joint_account" = true AND "holder" IS NULL;
--> statement-breakpoint
ALTER TABLE "finance_account" DROP COLUMN IF EXISTS "joint_account";
--> statement-breakpoint
ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "bank_name" text;
--> statement-breakpoint
ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "expected_interest_cents" integer;
--> statement-breakpoint
ALTER TABLE "finance_account" DROP CONSTRAINT IF EXISTS "finance_account_expected_interest_cents_check";
--> statement-breakpoint
ALTER TABLE "finance_account" ADD CONSTRAINT "finance_account_expected_interest_cents_check" CHECK ("expected_interest_cents" IS NULL OR "expected_interest_cents" >= 0);
