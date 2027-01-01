-- What documents say about a farm, its fixed assets and its parcels
-- (documentation/plans/steuer-landwirtschaft.md, "Proposals from documents"): one reading per document.
CREATE TABLE "document_business_reading" (
	"document_id" integer PRIMARY KEY NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"source_kind" text,
	"facts" jsonb NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Assets and parcels the user turned down: not proposed again.
CREATE TABLE "finance_business_dismissal" (
	"user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_business_dismissal_pk" PRIMARY KEY("user_id","kind","key")
);
--> statement-breakpoint
ALTER TYPE "document_job_service" ADD VALUE IF NOT EXISTS 'business_facts';
