/**
 * Endpoints of the check after the guided tax return
 * (documentation/plans/steuer-durchgang.md, stage 5; rules in `tax-check/`).
 *
 * POST asks for the check of a return and year and evaluates it at once;
 * GET looks at it again (and evaluates when a verdict of the model arrived).
 * Asking needs `documents.edit`: from then on values go through without
 * a question.
 */

import { api, APIError, Query } from "encore.dev/api";
import { getAuthData } from "~encore/auth";
import { hasFinanceAdmin } from "../finance/account-acl";
import { requirePermission } from "../user/auth-handler";
import { evaluateTaxCheck, requestTaxCheck, type TaxCheckResponse } from "./tax-check/check";
import type { FinanceReader } from "./tax-form-values";

function caller(permission: "documents.view" | "documents.edit"): { userId: number; finance: FinanceReader | null } {
  const auth = getAuthData();
  if (!auth) throw APIError.unauthenticated("Unauthorized");
  requirePermission(auth, "module.documents");
  requirePermission(auth, permission);
  const finance = auth.scope !== "media" && auth.permissions.includes("finance.view") ? { financeAdmin: hasFinanceAdmin(auth) } : null;
  return { userId: parseInt(auth.userID, 10), finance };
}

function checkYear(year: number | undefined): number {
  if (year === undefined || !Number.isInteger(year) || year < 1990 || year > 2100) {
    throw APIError.invalidArgument("year must be between 1990 and 2100");
  }
  return year;
}

export interface TaxCheckQuery {
  year: Query<number>;
  /** A household member's own Steuerakte; the caller's own return when absent. */
  tax_return_person?: Query<number>;
}

export interface TaxCheckRequest {
  year: number;
  tax_return_person?: number;
}

export const getTaxCheck = api(
  { expose: true, method: "GET", path: "/documents/tax/check", auth: true },
  async ({ year, tax_return_person }: TaxCheckQuery): Promise<TaxCheckResponse> => {
    const { userId, finance } = caller("documents.view");
    return evaluateTaxCheck(userId, checkYear(year), tax_return_person ?? null, finance);
  },
);

export const runTaxCheck = api(
  { expose: true, method: "POST", path: "/documents/tax/check", auth: true },
  async ({ year, tax_return_person }: TaxCheckRequest): Promise<TaxCheckResponse> => {
    const { userId, finance } = caller("documents.edit");
    return requestTaxCheck(userId, checkYear(year), tax_return_person ?? null, finance);
  },
);
