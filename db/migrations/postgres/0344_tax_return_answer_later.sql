-- "Weiß ich noch nicht" in the guided tax return: a row without a value, source 'later'.
ALTER TABLE "tax_return_answer" ALTER COLUMN "value" DROP NOT NULL;
