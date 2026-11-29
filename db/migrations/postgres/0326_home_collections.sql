-- Haus › Anlagen, stage 5 (documentation/plans/haus-anlagen.md): systems and
-- spare parts go into collections, so a handbook of several systems can be
-- put together and exported as one PDF.
ALTER TABLE "document_collections" DROP CONSTRAINT IF EXISTS "document_collections_entity_type_check";--> statement-breakpoint
ALTER TABLE "document_collections" ADD CONSTRAINT "document_collections_entity_type_check"
  CHECK ("entity_type" IS NULL OR "entity_type" IN
    ('document', 'photo', 'album', 'transaction', 'security', 'meter', 'meter_reading', 'home_system', 'home_part'));--> statement-breakpoint
ALTER TABLE "collection_members" DROP CONSTRAINT IF EXISTS "collection_members_entity_type_check";--> statement-breakpoint
ALTER TABLE "collection_members" ADD CONSTRAINT "collection_members_entity_type_check"
  CHECK ("entity_type" IN ('photo', 'album', 'transaction', 'security', 'meter', 'meter_reading', 'home_system', 'home_part'));--> statement-breakpoint
-- As for the other member types: a deleted system or part leaves no member
-- behind that nothing resolves.
DROP TRIGGER IF EXISTS "collection_members_forget_home_system" ON "home_systems";--> statement-breakpoint
CREATE TRIGGER "collection_members_forget_home_system" AFTER DELETE ON "home_systems"
  FOR EACH ROW EXECUTE FUNCTION "collection_members_forget"('home_system');--> statement-breakpoint
DROP TRIGGER IF EXISTS "collection_members_forget_home_part" ON "home_parts";--> statement-breakpoint
CREATE TRIGGER "collection_members_forget_home_part" AFTER DELETE ON "home_parts"
  FOR EACH ROW EXECUTE FUNCTION "collection_members_forget"('home_part');
