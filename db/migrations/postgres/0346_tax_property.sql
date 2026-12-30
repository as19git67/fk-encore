-- Rented properties for the Anlage V (documentation/plans/steuer-vermietung.md).
-- One Anlage V per property: its values gather under `property:<id>`.
CREATE TABLE "tax_property" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "tax_property_user" ON "tax_property" ("user_id");
--> statement-breakpoint
-- Which property a Beleg is about; without a row a user with exactly one property means that one.
CREATE TABLE "document_tax_property" (
	"document_id" integer PRIMARY KEY NOT NULL REFERENCES "documents"("id") ON DELETE cascade,
	"property_id" integer NOT NULL REFERENCES "tax_property"("id") ON DELETE cascade
);
