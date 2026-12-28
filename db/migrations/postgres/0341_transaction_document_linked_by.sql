-- Who made a link between a booking and a document
-- (documentation/plans/zahlungsnachweis.md › "Linking the debits"):
-- 'auto' = the server linked an insurance premium's debit itself, and may
-- move it to a newer Beleg of the same contract. NULL = by hand (or an
-- accepted suggestion): never moved or removed by the server.
ALTER TABLE "finance_transaction_document" ADD COLUMN IF NOT EXISTS "linked_by" text;
