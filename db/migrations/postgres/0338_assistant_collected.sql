-- The collection of an assistant conversation: photos a list tool put aside
-- with `collect` over many calls (a loop over years or albums), for one card
-- at the end instead of one card per step.
CREATE TABLE IF NOT EXISTS "assistant_collected" (
  "conversation_id" integer NOT NULL REFERENCES "assistant_conversation"("id") ON DELETE CASCADE,
  "type" text NOT NULL,
  "item_id" integer NOT NULL,
  "collected_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("conversation_id", "type", "item_id")
);
