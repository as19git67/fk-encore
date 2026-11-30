-- Haus › Anlagen, stage 7 (documentation/plans/haus-anlagen.md): OAuth 2.1
-- for hosted AI clients (custom connectors). A client registers itself
-- (RFC 7591), the user allows it on a consent page in the app, and the
-- grant becomes a row of personal_access_tokens like a hand-made token —
-- listed, revocable and named on what it writes in the same way.
CREATE TABLE IF NOT EXISTS "oauth_clients" (
  "id" serial PRIMARY KEY,
  "client_id" text NOT NULL UNIQUE,
  -- SHA-256 of the secret for clients registered with a secret; null for public clients.
  "client_secret_hash" text,
  "client_name" text NOT NULL,
  "redirect_uris" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "token_endpoint_auth_method" text NOT NULL DEFAULT 'none'
    CHECK ("token_endpoint_auth_method" IN ('none', 'client_secret_post', 'client_secret_basic')),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  -- Set by the first consent; a client without one is removed after a day.
  "consented_at" timestamp with time zone
);--> statement-breakpoint
-- One-time authorization codes, ten minutes, bound to client, user, redirect and PKCE challenge.
CREATE TABLE IF NOT EXISTS "oauth_codes" (
  "code_hash" text PRIMARY KEY,
  "client_id" integer NOT NULL REFERENCES "oauth_clients"("id") ON DELETE CASCADE,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "redirect_uri" text NOT NULL,
  "code_challenge" text NOT NULL,
  "scopes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "resource" text,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone
);--> statement-breakpoint
-- A grant through OAuth: its client, the current refresh token and when the
-- current access token runs out. A hand-made token leaves all three null.
ALTER TABLE "personal_access_tokens" ADD COLUMN IF NOT EXISTS "oauth_client_id" integer
  REFERENCES "oauth_clients"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD COLUMN IF NOT EXISTS "refresh_hash" text UNIQUE;--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD COLUMN IF NOT EXISTS "access_expires_at" timestamp with time zone;
