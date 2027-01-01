/**
 * The order of the guided tax return (documentation/plans/
 * steuer-durchgang.md): which questions are asked, for whom, and in which
 * order, given the answers so far. Pure: the endpoint loads the answers and
 * the household, this file decides.
 *
 * - A gated block is asked only after its gate is "ja"; "nein" skips it.
 * - A gate the app cannot answer in advance (no Beleg of the block's kinds
 *   in the year, no "ja" last year) is not asked in its place but in the
 *   closing block, in one list with the others (decision 2 of the plan).
 *   Once answered there, the block comes back in its place.
 * - A question with `when` is asked once all its conditions hold; an
 *   unanswered condition holds nothing.
 * - A question with `years` is asked in those years only, one with
 *   `farmOnly` only where the app knows of a farm.
 */

import { INTERVIEW_BLOCKS, askedIn, scopeOf, type Condition, type InterviewBlock, type InterviewQuestion, type InterviewScope } from "./questions";

export type AnswerValue = boolean | number | string;

export interface WalkState {
  /** The year of the return. */
  year: number;
  /** The app knows of a farm (a business or a Beleg of one). */
  farm?: boolean;
  /** By `${question}|${scope}`. */
  answers: ReadonlyMap<string, AnswerValue>;
  /** `["self"]`, or `["self", "spouse"]` under joint assessment. */
  persons: readonly string[];
  /** `child:<id>` of each child of the household. */
  children: readonly string[];
  /** Blocks whose gate the app knows to be "ja": a Beleg of their kinds this year, or "ja" last year. */
  known: ReadonlySet<string>;
  /** Questions put off with "Weiß ich noch nicht", by `${question}|${scope}`. */
  later?: ReadonlySet<string>;
}

export interface WalkStep {
  block: string;
  question: string;
  /** `return`, `self`, `spouse` or `child:<id>`. */
  scope: string;
  gate: boolean;
  /** A gate asked in the closing list rather than in its place. */
  deferred: boolean;
  value: AnswerValue | null;
  /** "Weiß ich noch nicht": without an answer, but the walk goes on past it. */
  later: boolean;
}

export const answerKey = (question: string, scope: string): string => `${question}|${scope}`;

function instances(scope: InterviewScope, state: WalkState): readonly string[] {
  if (scope === "return") return ["return"];
  if (scope === "person") return state.persons;
  return state.children;
}

/** The scope kind of a scope string. */
function kindOf(scope: string): InterviewScope {
  if (scope === "return") return "return";
  if (scope.startsWith("child:")) return "child";
  return "person";
}

function conditionScope(cond: Condition, scope: string): string | null {
  const found = INTERVIEW_BLOCKS.flatMap((b) => [
    ...(b.gate ? [{ b, q: b.gate, gate: true }] : []),
    ...b.questions.map((q) => ({ b, q, gate: false })),
  ]).find((x) => x.q.key === cond.question);
  if (!found) return null;
  const kind = scopeOf(found.b, found.q, found.gate);
  if (kind === "return") return "return";
  return kind === kindOf(scope) ? scope : null;
}

function holds(question: InterviewQuestion, scope: string, state: WalkState): boolean {
  if (!askedIn(question, state.year) || (question.farmOnly && !state.farm)) return false;
  return (question.when ?? []).every((cond) => {
    const at = conditionScope(cond, scope);
    if (at === null) return false;
    const value = state.answers.get(answerKey(cond.question, at));
    if (value === undefined) return false;
    return Array.isArray(cond.is) ? cond.is.includes(value as string) : cond.is === value;
  });
}

function step(block: InterviewBlock, question: InterviewQuestion, scope: string, state: WalkState, gate = false, deferred = false): WalkStep {
  const key = answerKey(question.key, scope);
  return { block: block.key, question: question.key, scope, gate, deferred, value: state.answers.get(key) ?? null, later: state.later?.has(key) ?? false };
}

/** The questions of a block for the instances its gate let through. */
function blockQuestions(block: InterviewBlock, open: readonly string[], state: WalkState): WalkStep[] {
  const out: WalkStep[] = [];
  const own = block.questions.filter((q) => (q.scope ?? block.scope) === block.scope);
  const other = block.questions.filter((q) => (q.scope ?? block.scope) !== block.scope);
  for (const scope of open) {
    for (const q of own) if (holds(q, scope, state)) out.push(step(block, q, scope, state));
  }
  for (const q of other) {
    for (const scope of instances(q.scope!, state)) if (holds(q, scope, state)) out.push(step(block, q, scope, state));
  }
  return out;
}

/** Every question the walk asks now, in order, with the answers so far. */
export function walkSteps(state: WalkState): WalkStep[] {
  const steps: WalkStep[] = [];
  const deferred: WalkStep[] = [];
  for (const block of INTERVIEW_BLOCKS) {
    if (block.key === "abschluss") steps.push(...deferred);
    const gate = block.gate;
    if (!gate) {
      steps.push(...blockQuestions(block, instances(block.scope, state), state));
      continue;
    }
    const gateScopes = block.scope === "person" ? state.persons : ["return"];
    const open: string[] = [];
    for (const scope of gateScopes) {
      const s = step(block, gate, scope, state, true);
      if (s.value === null && !state.known.has(block.key)) {
        deferred.push({ ...s, deferred: true });
        continue;
      }
      steps.push(s);
      if (s.value === true) open.push(scope);
    }
    if (!open.length) continue;
    steps.push(...blockQuestions(block, block.scope === "person" ? open : instances(block.scope, state), state));
  }
  return steps;
}

/** The first question still without an answer and not put off, or null when the walk is through. */
export function nextStep(steps: readonly WalkStep[]): WalkStep | null {
  return steps.find((s) => s.value === null && !s.later) ?? null;
}
