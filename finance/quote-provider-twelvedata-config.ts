/**
 * The Twelve Data provider from the deployment's configuration: the secret
 * `TwelveDataApiKey` (env `TWELVE_DATA_API_KEY`), and
 * `FINANCE_TWELVEDATA_DAILY_CALLS` for a plan with a bigger day than the
 * free 800 credits. Without the key there is no Twelve Data.
 */

import { secret } from "encore.dev/config";

import { createTwelveDataProvider, type TwelveDataProvider } from "./quote-provider-twelvedata";

const twelveDataApiKey = secret("TwelveDataApiKey");

export function twelveDataFromEnvironment(): TwelveDataProvider | null {
  let key: string;
  try {
    key = twelveDataApiKey().trim();
  } catch {
    return null;
  }
  if (!key) return null;
  const raw = Number(process.env.FINANCE_TWELVEDATA_DAILY_CALLS);
  return createTwelveDataProvider(key, { dailyCalls: Number.isInteger(raw) && raw > 0 ? raw : undefined });
}
