-- Answers of the guided tax return (documentation/plans/steuer-durchgang.md).
CREATE TABLE "tax_return_answer" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"tax_return_person_id" integer REFERENCES "user_subject_persons"("id") ON DELETE cascade,
	"tax_year" integer NOT NULL,
	"question_key" text NOT NULL,
	"scope" text NOT NULL,
	"value" jsonb NOT NULL,
	"source" text DEFAULT 'walk' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tax_return_answer_key" ON "tax_return_answer" ("user_id", coalesce("tax_return_person_id", 0), "tax_year", "question_key", "scope");
