import { describe, expect, it } from "vitest";
import { INTERVIEW_BLOCKS, findQuestion, scopeOf } from "./questions";
import { CATALOGUE_YEARS, findFormField } from "../tax-forms/catalogue";
import { TAX_SECTIONS } from "../tax-sections";
import { answerKey, nextStep, walkSteps, type AnswerValue, type WalkState } from "./walk";

function state(answers: Record<string, AnswerValue> = {}, extra: Partial<WalkState> = {}): WalkState {
  return { year: 2026, answers: new Map(Object.entries(answers)), persons: ["self"], children: [], known: new Set(), ...extra };
}

const keys = (s: WalkState) => walkSteps(s).map((x) => `${x.question}|${x.scope}`);

describe("question catalogue", () => {
  it("names only known form sections", () => {
    const slugs = new Set<string>(TAX_SECTIONS.map((s) => s.slug));
    for (const block of INTERVIEW_BLOCKS) {
      for (const slug of block.anlagen) expect(slugs.has(slug), `${block.key}: ${slug}`).toBe(true);
    }
  });

  it("has 13 blocks in order with unique keys", () => {
    expect(INTERVIEW_BLOCKS.map((b) => b.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    const all = INTERVIEW_BLOCKS.flatMap((b) => [...(b.gate ? [b.gate.key] : []), ...b.questions.map((q) => q.key)]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("names only questions that exist in its conditions", () => {
    for (const b of INTERVIEW_BLOCKS) {
      for (const q of b.questions) for (const c of q.when ?? []) expect(findQuestion(c.question), `${q.key} → ${c.question}`).toBeDefined();
    }
  });

  it("gives every choice its options and an answer a form field of the same kind and scope", () => {
    for (const b of INTERVIEW_BLOCKS) {
      for (const q of b.questions) {
        if (q.kind === "choice") expect(q.options?.length, q.key).toBeGreaterThan(1);
        if (!q.formKey) continue;
        expect(["amount", "count", "items", "flag"], q.key).toContain(q.kind);
        for (const year of CATALOGUE_YEARS) {
          const field = findFormField(year, q.formKey);
          expect(field, `${q.key} → ${q.formKey}`).toBeDefined();
          // The posts of a list are amounts, a "ja" is a 1.
          expect(field!.kind, q.key).toBe(q.kind === "items" ? "amount" : q.kind === "flag" ? "count" : q.kind);
          // A person's answer feeds a person's field, the return's the return's.
          expect(field!.scope, q.key).toBe(scopeOf(b, q, false));
          expect(b.anlagen, `${q.key} fills ${field!.anlage}`).toContain(field!.anlage);
        }
      }
    }
  });
});

describe("walkSteps", () => {
  it("asks gates without Beleg or last year at the end, in one list", () => {
    const steps = walkSteps(state());
    const deferred = steps.filter((s) => s.deferred).map((s) => s.question);
    expect(deferred).toEqual(["kinder.gate", "arbeit.gate", "rente.gate", "kapital.gate", "vermietung.gate", "betrieb.gate", "sonstige.gate", "haushaltsnah.gate", "belastungen.gate"]);
    const firstDeferred = steps.findIndex((s) => s.deferred);
    expect(steps.slice(firstDeferred).some((s) => s.block === "vorsorge")).toBe(false);
    expect(steps.at(-1)!.question).toBe("abschluss.vollstaendig");
  });

  it("asks a known gate in its place and its block after a yes", () => {
    const known = new Set(["arbeit"]);
    const before = keys(state({}, { known }));
    expect(before.indexOf("arbeit.gate|self")).toBeLessThan(before.indexOf("vorsorge.kv_art|self"));
    expect(before).not.toContain("n.pendeln|self");
    const after = keys(state({ [answerKey("arbeit.gate", "self")]: true }, { known }));
    expect(after).toContain("n.pendeln|self");
    expect(after).not.toContain("n.entfernung_km|self");
    expect(keys(state({ "arbeit.gate|self": true, "n.pendeln|self": true }))).toContain("n.entfernung_km|self");
  });

  it("brings a block back in its place once its deferred gate is answered", () => {
    const k = keys(state({ "vermietung.gate|return": true }));
    expect(k.indexOf("v.ganzjaehrig|return")).toBeLessThan(k.indexOf("vorsorge.kv_art|self"));
    expect(walkSteps(state({ "vermietung.gate|return": true })).find((s) => s.question === "vermietung.gate")!.deferred).toBe(false);
  });

  it("skips a block on no", () => {
    const k = keys(state({ "haushaltsnah.gate|return": false }, { known: new Set(["haushaltsnah"]) }));
    expect(k).toContain("haushaltsnah.gate|return");
    expect(k.some((x) => x.startsWith("h."))).toBe(false);
  });

  it("asks person blocks for each spouse under joint assessment", () => {
    const s = state({ "arbeit.gate|self": true, "arbeit.gate|spouse": false }, { persons: ["self", "spouse"] });
    const k = keys(s);
    expect(k).toContain("vorsorge.kv_art|spouse");
    expect(k).toContain("haushalt.religion|spouse");
    expect(k).toContain("n.pendeln|self");
    expect(k).not.toContain("n.pendeln|spouse");
  });

  it("asks child questions per child, conditions per child, return questions once", () => {
    const s = state({
      "kinder.gate|return": true,
      "haushalt.familienstand|return": "ledig",
      "kind.volljaehrig|child:1": true,
      "kind.volljaehrig|child:2": false,
    }, { children: ["child:1", "child:2"] });
    const k = keys(s);
    expect(k).toContain("kind.ausbildung|child:1");
    expect(k).not.toContain("kind.ausbildung|child:2");
    expect(k.filter((x) => x.startsWith("kinder.alleinerziehend"))).toEqual(["kinder.alleinerziehend|return"]);
    expect(k.indexOf("kind.schulgeld|child:1")).toBeLessThan(k.indexOf("kind.kindergeld_ganzjaehrig|child:2"));
  });

  it("follows a choice: the assessment only when married", () => {
    expect(keys(state({ "haushalt.familienstand|return": "ledig" }))).not.toContain("haushalt.veranlagung|return");
    expect(keys(state({ "haushalt.familienstand|return": "verheiratet" }))).toContain("haushalt.veranlagung|return");
  });

  it("asks for the Tarifermäßigung only with a farm and only in the last year of a period", () => {
    const asked = (year: number, farm: boolean) => keys(state({ "betrieb.gate|return": true }, { year, farm })).includes("b.tarifermaessigung_32c|return");
    expect([2022, 2023, 2024, 2025, 2026, 2027, 2028, 2031].filter((y) => asked(y, true))).toEqual([2022, 2025, 2028]);
    expect(asked(2025, false)).toBe(false);
  });

  it("names the first open question", () => {
    expect(nextStep(walkSteps(state()))!.question).toBe("haushalt.familienstand");
    expect(nextStep(walkSteps(state({ "haushalt.familienstand|return": "ledig" })))!.question).toBe("haushalt.religion");
  });
});
