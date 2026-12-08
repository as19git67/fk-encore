-- An exemption order shared with the household (documentation/plans/
-- freistellungsauftraege.md, sharing, #1549): every member of the group
-- sees it and it counts in their household's allowance; changing it stays
-- with its creator and the group's owners. Existing orders stay private.

ALTER TABLE "finance_exemption_order" ADD COLUMN IF NOT EXISTS "group_id" integer REFERENCES "groups"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "finance_exemption_order_group_idx" ON "finance_exemption_order" ("group_id");
