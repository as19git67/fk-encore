-- The rent of a property is found by one or more tags: a booking counts when it
-- carries all of them (documentation/plans/steuer-vermietung.md, stage 2).
ALTER TABLE "tax_property" ADD COLUMN "booking_tags" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
UPDATE "tax_property" SET "booking_tags" = ARRAY["booking_tag"] WHERE "booking_tag" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "tax_property" DROP COLUMN "booking_tag";
--> statement-breakpoint
-- What was turned down stays turned down; a proposal is a JSON list of tags now.
UPDATE "tax_property_dismissal" SET "field" = 'booking_tags', "value" = json_build_array("value")::text WHERE "field" = 'booking_tag';
