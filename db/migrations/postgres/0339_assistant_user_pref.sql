-- Settings of the assistant per user, e.g. whether a program the assistant
-- wrote is shown on a card before it runs (`review_scripts`).
CREATE TABLE IF NOT EXISTS "assistant_user_pref" (
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "key" text NOT NULL,
  "value" jsonb NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "key")
);
