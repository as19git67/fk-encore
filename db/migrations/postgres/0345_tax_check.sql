-- Check after the guided tax return (documentation/plans/steuer-durchgang.md, stage 5).
-- The check the user asked for, per return and year: values are judged from then on.
CREATE TABLE "tax_return_check" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"tax_return_person_id" integer REFERENCES "user_subject_persons"("id") ON DELETE cascade,
	"tax_year" integer NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"evaluated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tax_return_check_key" ON "tax_return_check" ("user_id", coalesce("tax_return_person_id", 0), "tax_year");
--> statement-breakpoint
-- The local model's judgement of one Beleg for the kind it was read as; never a number.
CREATE TABLE "document_tax_check" (
	"document_id" integer PRIMARY KEY NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"evidence_kind" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- The outcome of the check per read value. `value` is the value it judged:
-- once the value changes, the outcome no longer holds.
CREATE TABLE "document_tax_value_check" (
	"value_id" integer PRIMARY KEY NOT NULL REFERENCES "document_tax_value"("id") ON DELETE cascade,
	"accepted" boolean NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"value" bigint NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TYPE "document_job_service" ADD VALUE IF NOT EXISTS 'tax_check';
