-- Church tax per person of the tax household and joint accounts of spouses
-- (documentation/plans/freistellungsauftraege.md, #1549): the tax a bank
-- withholds above an exemption order includes church tax at the person's
-- rate (8 or 9 %), and a joint account of spouses is covered only by a
-- joint order.

ALTER TABLE "user_subject_persons" ADD COLUMN IF NOT EXISTS "church_tax_pct" integer;
--> statement-breakpoint
ALTER TABLE "user_subject_persons" DROP CONSTRAINT IF EXISTS "user_subject_persons_church_tax_pct_check";
--> statement-breakpoint
ALTER TABLE "user_subject_persons" ADD CONSTRAINT "user_subject_persons_church_tax_pct_check" CHECK ("church_tax_pct" IS NULL OR "church_tax_pct" IN (8, 9));
--> statement-breakpoint
ALTER TABLE "finance_account" ADD COLUMN IF NOT EXISTS "joint_account" boolean NOT NULL DEFAULT false;
