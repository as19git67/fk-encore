-- A farm's year runs from July to June unless it says otherwise (§ 4a EStG);
-- who runs the business and whether it is a Kleinunternehmer (§ 19 UStG)
-- decide where its figures go on the forms (documentation/plans/steuer-landwirtschaft.md).
ALTER TABLE "finance_business" ADD COLUMN "fiscal_year_start" integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE "finance_business" ADD COLUMN "operator" text NOT NULL DEFAULT 'self';
--> statement-breakpoint
ALTER TABLE "finance_business" ADD COLUMN "small_business" boolean;
--> statement-breakpoint
UPDATE "finance_business" SET "fiscal_year_start" = 7 WHERE "kind" = 'landwirtschaft';
--> statement-breakpoint
-- Farm Belege had no kind to be read as; without the empty reading "Belegwerte nachlesen" takes them up.
DELETE FROM "document_tax_reading" r
 WHERE r."evidence_kind" IS NULL
   AND EXISTS (SELECT 1 FROM "document_tax_sections" s
                WHERE s."document_id" = r."document_id" AND s."tax_section" IN ('anlage-l', 'betriebsausgaben-l'));
