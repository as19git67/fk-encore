-- The address the user picked among those their documents name, for a property
-- whose own street does not say which one it is; '' when it is none of them
-- (documentation/plans/steuer-vermietung.md, stage 4).
ALTER TABLE "tax_property" ADD COLUMN "document_street" text;
--> statement-breakpoint
-- Of long contracts only the beginning was read: they are read again on the next "Aus Belegen vorschlagen".
DELETE FROM "document_property_reading" r USING "documents" d
 WHERE d."id" = r."document_id" AND r."source_kind" IN ('kaufvertrag', 'mietvertrag', 'versicherung')
   AND length(d."extracted_text") > 12500;
