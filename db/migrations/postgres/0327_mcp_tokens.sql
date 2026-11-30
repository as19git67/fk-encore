-- Haus › Anlagen, stage 6 (documentation/plans/haus-anlagen.md): an AI client
-- reads and writes the handbook over MCP with a personal access token.
-- Only the SHA-256 of a token is stored; the token is shown once.
CREATE TABLE IF NOT EXISTS "personal_access_tokens" (
  "id" serial PRIMARY KEY,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "token_hash" text NOT NULL UNIQUE,
  "scopes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone,
  "last_used_at" timestamp with time zone,
  "revoked_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personal_access_tokens_user_idx" ON "personal_access_tokens" ("user_id");--> statement-breakpoint
-- Every write through MCP, with the state before it, so it can be undone.
CREATE TABLE IF NOT EXISTS "mcp_changes" (
  "id" serial PRIMARY KEY,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_id" integer REFERENCES "personal_access_tokens"("id") ON DELETE SET NULL,
  "client_name" text NOT NULL,
  "tool" text NOT NULL,
  "target_kind" text NOT NULL CHECK ("target_kind" IN ('note', 'reading', 'part', 'guide', 'system')),
  "target_id" integer NOT NULL,
  "summary" text NOT NULL,
  "previous" jsonb,
  "result" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "undone_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_changes_user_idx" ON "mcp_changes" ("user_id", "created_at");--> statement-breakpoint
-- Which client wrote it ("via <name>" on the page); null = the app itself.
ALTER TABLE "home_systems" ADD COLUMN IF NOT EXISTS "created_via" text;--> statement-breakpoint
ALTER TABLE "home_system_notes" ADD COLUMN IF NOT EXISTS "created_via" text;--> statement-breakpoint
ALTER TABLE "home_parts" ADD COLUMN IF NOT EXISTS "created_via" text;--> statement-breakpoint
ALTER TABLE "home_system_guides" ADD COLUMN IF NOT EXISTS "updated_via" text;--> statement-breakpoint
ALTER TABLE "home_system_guide_revisions" ADD COLUMN IF NOT EXISTS "edited_via" text;--> statement-breakpoint
ALTER TABLE "meter_readings" ADD COLUMN IF NOT EXISTS "created_via" text;
--> statement-breakpoint
ALTER TABLE "meter_readings" DROP CONSTRAINT IF EXISTS "meter_readings_source_check";--> statement-breakpoint
ALTER TABLE "meter_readings" ADD CONSTRAINT "meter_readings_source_check"
  CHECK ("source" IN ('manual', 'ocr', 'api', 'mcp'));
