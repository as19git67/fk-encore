-- Exemption orders (Freistellungsaufträge) and the saver's allowance
-- (documentation/plans/freistellungsauftraege.md, stage 1, issue #1549).

CREATE TABLE IF NOT EXISTS "finance_saver_allowance" (
  "valid_from_tax_year" integer PRIMARY KEY,
  "single_cents" integer NOT NULL,
  "joint_cents" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
INSERT INTO "finance_saver_allowance" ("valid_from_tax_year", "single_cents", "joint_cents") VALUES
  (2009, 80100, 160200),
  (2023, 100000, 200000)
ON CONFLICT ("valid_from_tax_year") DO NOTHING;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "finance_exemption_order" (
  "id" serial PRIMARY KEY,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bank_name" text NOT NULL,
  "bankcontact_id" integer REFERENCES "finance_bankcontact"("id") ON DELETE SET NULL,
  "owner" text NOT NULL CHECK ("owner" IN ('self', 'spouse', 'joint')),
  "amount_cents" integer NOT NULL CHECK ("amount_cents" >= 0),
  "valid_from_tax_year" integer NOT NULL,
  "valid_to_tax_year" integer,
  "note" text,
  "document_id" integer REFERENCES "documents"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "finance_exemption_order_years" CHECK ("valid_to_tax_year" IS NULL OR "valid_to_tax_year" >= "valid_from_tax_year")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "finance_exemption_order_user_idx" ON "finance_exemption_order" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "finance_exemption_order_account" (
  "order_id" integer NOT NULL REFERENCES "finance_exemption_order"("id") ON DELETE CASCADE,
  "account_id" integer NOT NULL REFERENCES "finance_account"("id") ON DELETE CASCADE,
  CONSTRAINT "finance_exemption_order_account_pkey" PRIMARY KEY ("order_id", "account_id")
);
