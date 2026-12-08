-- Interest read from bank statements (documentation/plans/freistellungsauftraege.md,
-- stage 2, issue #1549). One reading per document; the account by IBAN, else by
-- the accounts of the bank's exemption order, else only IBAN and bank name.

CREATE TABLE IF NOT EXISTS "finance_interest_reading" (
  "id" serial PRIMARY KEY,
  "document_id" integer NOT NULL REFERENCES "documents"("id") ON DELETE CASCADE,
  "account_id" integer REFERENCES "finance_account"("id") ON DELETE SET NULL,
  "iban" text,
  "bank_name" text,
  "period_from" date,
  "period_to" date,
  "interest_cents" integer NOT NULL CHECK ("interest_cents" >= 0),
  "rate_bp" integer,
  "tax_withheld_cents" integer,
  "allowance_used_cents" integer,
  "year_total_cents" integer,
  "method" text NOT NULL CHECK ("method" IN ('regex', 'llm', 'user')),
  "status" text NOT NULL DEFAULT 'proposed' CHECK ("status" IN ('proposed', 'accepted', 'rejected')),
  "transaction_id" bigint REFERENCES "finance_transaction"("id") ON DELETE SET NULL,
  "quote" text,
  "page" integer,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "finance_interest_reading_document_unique" ON "finance_interest_reading" ("document_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "finance_interest_reading_transaction_unique" ON "finance_interest_reading" ("transaction_id") WHERE "transaction_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "finance_interest_reading_account_idx" ON "finance_interest_reading" ("account_id", "period_to");
