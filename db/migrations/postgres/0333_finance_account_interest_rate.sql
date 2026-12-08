-- Interest rate entered on an account, the fallback when no statement
-- states one (documentation/plans/freistellungsauftraege.md, stage 3, #1549).

ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "interest_rate_bp" integer;
--> statement-breakpoint
ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "interest_rate_note" text;
--> statement-breakpoint
ALTER TABLE "finance_account" DROP CONSTRAINT IF EXISTS "finance_account_interest_rate_bp_check";
--> statement-breakpoint
ALTER TABLE "finance_account" ADD CONSTRAINT "finance_account_interest_rate_bp_check" CHECK ("interest_rate_bp" IS NULL OR ("interest_rate_bp" > 0 AND "interest_rate_bp" <= 2000));
