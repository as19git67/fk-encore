-- Details of a rented property for the Anlage V (documentation/plans/steuer-vermietung.md, stages 2 and 3).
-- Address (Zeilen 4/5), purchase and building year with the building's cost for the AfA (Zeile 33),
-- the tag of the incoming rent bookings with the monthly split of the rent (Zeilen 13/20),
-- and whether it is let to relatives (Zeilen 19/22 instead of 13/20).
ALTER TABLE "tax_property" ADD COLUMN "street" text;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "postal_city" text;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "acquired_on" date;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "completed_year" integer;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "building_cost_cents" bigint;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "afa_rate_bp" integer;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "booking_tag" text;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "rent_cold_cents" integer;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "rent_utilities_cents" integer;
--> statement-breakpoint
ALTER TABLE "tax_property" ADD COLUMN "relatives" boolean DEFAULT false NOT NULL;
