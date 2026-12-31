-- What old documents say about a rented property (documentation/plans/steuer-vermietung.md, stage 4).
-- One reading per document: a filed tax return can hold several Anlagen V, so the facts are a list,
-- one entry per property the document names.
CREATE TABLE "document_property_reading" (
	"document_id" integer PRIMARY KEY NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"source_kind" text,
	"tax_year" integer,
	"facts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Proposals the user turned down: the same value is not proposed again.
CREATE TABLE "tax_property_dismissal" (
	"property_id" integer NOT NULL REFERENCES "tax_property"("id") ON DELETE cascade,
	"field" text NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_property_dismissal_pk" PRIMARY KEY("property_id","field","value")
);
--> statement-breakpoint
ALTER TYPE "document_job_service" ADD VALUE IF NOT EXISTS 'property_facts';
