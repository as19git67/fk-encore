/**
 * Arithmetic for the assistant. The model never computes a figure in its
 * head (agent.ts), yet "wie viel sind 5 % davon", "und die Differenz?" or
 * "was ist das pro Monat?" are questions about figures already on the
 * screen. `calculate` takes them as an expression, evaluates it here and
 * prints operands and result, so the figure in the answer comes from a tool
 * like every other one and the checker can hold it against that result.
 *
 * The evaluator knows numbers, + − * / ( ) and a postfix % (= /100); no
 * names, no functions, nothing that could run code.
 */

import { toolDefinition } from "./catalog";

export const CALCULATE_NAME = "calculate";
const MAX_EXPRESSION = 200;

export const calculateDefinition = toolDefinition({
  name: CALCULATE_NAME,
  summary: "Evaluates an arithmetic expression on figures already in this conversation (a share, a percentage, a difference, a sum of a few amounts, a value per month) and prints the exact result. Use it for every figure you would otherwise compute yourself; take the operands exactly as a tool printed them.",
  parameters: {
    type: "object",
    properties: {
      expression: {
        type: "string",
        maxLength: MAX_EXPRESSION,
        description: "numbers with + - * / and parentheses; a decimal point (61.73) or comma (61,73); 5% means 0.05. Example for \"5 % von 1.234,56 €\": \"1234.56 * 5%\"",
      },
    },
    required: ["expression"],
  },
});

export class CalculationError extends Error {}

type Token = { kind: "num"; value: number } | { kind: "op"; value: string };

/** "1.234,56" and "1234,56" are German; "1234.56" is a decimal point. */
function parseNumber(raw: string): number | null {
  let s = raw;
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(?:,\d{3})+\.\d+$/.test(s)) s = s.replace(/,/g, "");
  else if (/^\d+,\d+$/.test(s)) s = s.replace(",", ".");
  else if (!/^\d+(?:\.\d+)?$|^\.\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  const src = expression.replace(/€|\beur\b/gi, " ").replace(/[×·]/g, "*").replace(/[÷]/g, "/").replace(/[−–]/g, "-");
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if ("+-*/()%".includes(ch)) { tokens.push({ kind: "op", value: ch }); i++; continue; }
    const m = /^[\d.,]+/.exec(src.slice(i));
    if (m) {
      const value = parseNumber(m[0]);
      if (value === null) throw new CalculationError(`"${m[0]}" is not a number; write it like 1234.56 or 1.234,56`);
      tokens.push({ kind: "num", value });
      i += m[0].length;
      continue;
    }
    throw new CalculationError(`"${ch}" is not allowed; only numbers, + - * / ( ) and %`);
  }
  return tokens;
}

/** Evaluates the expression; throws a `CalculationError` that names what is wrong. */
export function evaluate(expression: string): number {
  if (expression.length > MAX_EXPRESSION) throw new CalculationError(`the expression is longer than ${MAX_EXPRESSION} characters`);
  const tokens = tokenize(expression);
  if (!tokens.length) throw new CalculationError("the expression is empty");
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v: string) => { const t = peek(); return t?.kind === "op" && t.value === v; };

  const expr = (): number => {
    let left = term();
    while (isOp("+") || isOp("-")) {
      const op = (tokens[pos++] as { value: string }).value;
      const right = term();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };
  const term = (): number => {
    let left = factor();
    while (isOp("*") || isOp("/")) {
      const op = (tokens[pos++] as { value: string }).value;
      const right = factor();
      if (op === "/" && right === 0) throw new CalculationError("division by zero");
      left = op === "*" ? left * right : left / right;
    }
    return left;
  };
  const factor = (): number => {
    if (isOp("-")) { pos++; return -factor(); }
    if (isOp("+")) { pos++; return factor(); }
    let value: number;
    const t = peek();
    if (t?.kind === "num") {
      pos++;
      value = t.value;
    } else if (isOp("(")) {
      pos++;
      value = expr();
      if (!isOp(")")) throw new CalculationError("a parenthesis is not closed");
      pos++;
    } else {
      throw new CalculationError(t ? `"${t.value}" stands where a number belongs` : "the expression ends where a number belongs");
    }
    while (isOp("%")) { pos++; value /= 100; }
    return value;
  };

  const result = expr();
  if (pos < tokens.length) throw new CalculationError(`"${(tokens[pos] as { value: string | number }).value}" is left over; an operator is missing`);
  if (!Number.isFinite(result)) throw new CalculationError("the result is not a finite number");
  // Binary floating point leaves noise like 0.30000000000000004.
  return Number(result.toPrecision(12));
}

const de = (n: number, digits?: number) =>
  n.toLocaleString("de-DE", digits === undefined ? { maximumFractionDigits: 10 } : { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** What the model reads: the expression, the result, and the result as a German amount. */
export function calculationText(expression: string, result: number): string {
  const lines = [`${expression.trim()} = ${result}`, `German notation: ${de(result)}`];
  if (Math.abs(Math.round(result * 100) - result * 100) > 1e-6) lines.push(`rounded to two decimals (for an amount in €): ${de(result, 2)}`);
  return lines.join("\n");
}

/** The tool's answer to one call: the result text, or an error for the model to fix. */
export function runCalculate(args: Record<string, unknown>): { text: string; error?: string } {
  const expression = typeof args.expression === "string" ? args.expression : "";
  if (!expression.trim()) return { text: "error: calculate needs expression, e.g. \"1234.56 * 5%\"", error: "expression missing" };
  try {
    return { text: calculationText(expression, evaluate(expression)) };
  } catch (err) {
    if (!(err instanceof CalculationError)) throw err;
    return { text: `error: calculate could not evaluate "${expression}": ${err.message}. Fix the expression and call again.`, error: err.message };
  }
}
