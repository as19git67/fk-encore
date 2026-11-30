-- Haus › Anlagen, MCP tools for moving a whole handbook in (documentation/plans/haus-anlagen.md,
-- "Tools (second set)"): which client wrote or last changed an item, a photo, a
-- meter, a system or a part, and the new kinds of change in the undo log.
ALTER TABLE "home_systems" ADD COLUMN IF NOT EXISTS "updated_via" text;--> statement-breakpoint
ALTER TABLE "home_parts" ADD COLUMN IF NOT EXISTS "updated_via" text;--> statement-breakpoint
ALTER TABLE "home_system_items" ADD COLUMN IF NOT EXISTS "created_via" text;--> statement-breakpoint
ALTER TABLE "home_system_items" ADD COLUMN IF NOT EXISTS "updated_via" text;--> statement-breakpoint
ALTER TABLE "home_system_items" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone NOT NULL DEFAULT now();--> statement-breakpoint
ALTER TABLE "home_media" ADD COLUMN IF NOT EXISTS "created_via" text;--> statement-breakpoint
ALTER TABLE "meters" ADD COLUMN IF NOT EXISTS "created_via" text;--> statement-breakpoint
ALTER TABLE "mcp_changes" DROP CONSTRAINT IF EXISTS "mcp_changes_target_kind_check";--> statement-breakpoint
ALTER TABLE "mcp_changes" ADD CONSTRAINT "mcp_changes_target_kind_check"
  CHECK ("target_kind" IN ('note', 'reading', 'part', 'guide', 'system', 'item', 'meter', 'media'));
