-- The part of a booking that belongs to one linked document
-- (documentation/plans/zahlungsnachweis.md): a collective transfer paying
-- several invoices, or a partial payment. NULL = the whole booking.
ALTER TABLE "finance_transaction_document" ADD COLUMN IF NOT EXISTS "share" numeric(12, 2);
