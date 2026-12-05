-- Exchange rates to the euro per day (#1701): the portfolio converts cost
-- at the day of each transaction and value at the valuation day. Filled from
-- the ECB's euro reference rates by the job `finance-fx-rates`; never a
-- number in the code.
CREATE TABLE IF NOT EXISTS "finance_fx_rate" (
  "currency" text NOT NULL,
  "day" date NOT NULL,
  "per_eur" numeric(20, 8) NOT NULL,
  "source" text NOT NULL,
  "fetched_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "finance_fx_rate_pkey" PRIMARY KEY ("currency", "day")
);
