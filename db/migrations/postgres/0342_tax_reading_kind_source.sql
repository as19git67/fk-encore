-- The Beleg dialog lets the user say which kind of evidence a document is;
-- the reading then takes that kind instead of asking the model.
ALTER TABLE "document_tax_reading" ADD COLUMN "kind_source" text DEFAULT 'model' NOT NULL;
