import { describe, expect, it } from "vitest";
import { firstName, personLabel } from "./tax-person-names";

describe("tax person names", () => {
  it("takes the first word of a full name", () => {
    expect(firstName("  Erika Mustermann ")).toBe("Erika");
    expect(firstName("")).toBeNull();
    expect(firstName(null)).toBeNull();
  });

  it("names the persons of the return, with du and Ehegatte as fallback", () => {
    const names = new Map([["self", "Max"], ["spouse", "Erika"]]);
    expect(personLabel("self", true, names)).toBe("Person A (Max)");
    expect(personLabel("spouse", true, names)).toBe("Person B (Erika)");
    expect(personLabel("self", false, names)).toBe("Max");
    expect(personLabel("self", true, new Map())).toBe("Person A (du)");
    expect(personLabel("spouse", true, new Map())).toBe("Person B (Ehegatte)");
    expect(personLabel("self", false, new Map())).toBe("Du");
  });
});
