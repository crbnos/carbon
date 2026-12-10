// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyMutant,
  matchesTemplate,
  mutantsOf,
  newTestNames,
  testNamesOf,
  testsOf,
  identifiersIn,
  reachable,
  namePattern,
  judgedAgainst
} from "./test-weight";

const SOURCE = `export function isAdult(age: number) {
  return age >= 18;
}

export function label(names: string[]) {
  return names.filter(Boolean).join(", ");
}`;

describe("mutantsOf", () => {
  it("mutates only the declarations the test imports", () => {
    const mutants = mutantsOf("a.ts", SOURCE, new Set(["isAdult"]));
    const texts = mutants.map((m) => applyMutant(SOURCE, m));
    expect(texts.some((t) => t.includes("(age) < (18)"))).toBe(true);
    expect(texts.some((t) => t.includes("age >= 19"))).toBe(true);
    expect(
      texts.every((t) => t.includes('names.filter(Boolean).join(", ")'))
    ).toBe(true);
  });

  it("mutates the whole module for a namespace or default import", () => {
    const texts = mutantsOf("a.ts", SOURCE, null).map((m) =>
      applyMutant(SOURCE, m)
    );
    expect(texts.some((t) => t.includes("return names.join"))).toBe(true);
    expect(texts.some((t) => t.includes('.join("")'))).toBe(true);
  });

  it("makes a function that returns a comparison answer true, then false", () => {
    const source = `export function isAdult(age: number) {
  return (age >= 18 || !age) && age !== 99;
}
export const isEmpty = (s: string) => s.length === 0;
export function join(names: string[]) {
  return names.join(", ");
}`;
    const texts = mutantsOf("a.ts", source, null).map((m) =>
      applyMutant(source, m)
    );
    expect(texts.some((t) => t.includes("return true;"))).toBe(true);
    expect(texts.some((t) => t.includes("return false;"))).toBe(true);
    expect(texts.some((t) => t.includes("=> true;"))).toBe(true);
    expect(texts.some((t) => t.includes("=> false;"))).toBe(true);
    expect(
      texts.some((t) => /join\(names[^]*return (true|false);/.test(t))
    ).toBe(false);
  });

  it("gives each mutant an id that names its edit", () => {
    const ids = mutantsOf("a.ts", SOURCE, null).map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("testNamesOf", () => {
  it("names each test by its describe titles and its own", () => {
    expect(
      testNamesOf(
        "a.test.ts",
        `describe("isAdult", () => {
  it("is true at 18", () => {});
  describe("under", () => { test("is false at 17", () => {}); });
  it.each([[1], [2]])("rejects %s", () => {});
});
it("stands alone", () => {});`
      )
    ).toEqual([
      "isAdult is true at 18",
      "isAdult under is false at 17",
      "isAdult rejects %s",
      "stands alone"
    ]);
  });
});

describe("newTestNames and matchesTemplate", () => {
  it("lists only the tests the change adds", () => {
    expect(newTestNames(["a", "b"], ["a", "b", "c"])).toEqual(["c"]);
  });

  it("matches vitest's names for the cases of an it.each template", () => {
    expect(matchesTemplate("rejects %s", "rejects 17")).toBe(true);
    expect(matchesTemplate("rejects $age", "rejects 17")).toBe(true);
    expect(matchesTemplate("rejects %s", "accepts 18")).toBe(false);
  });

  it("reads `$` and `%` literally in a title that is not an it.each template", () => {
    expect(matchesTemplate("charges $5 fee", "charges $10 fee", false)).toBe(
      false
    );
    expect(matchesTemplate("charges $5 fee", "charges $5 fee", false)).toBe(
      true
    );
    const re = new RegExp(namePattern(["charges $5 fee"], false));
    expect(re.test("charges $5 fee")).toBe(true);
    expect(re.test("charges $10 fee")).toBe(false);
  });
});

describe("judgedAgainst", () => {
  const added = new Map([
    [
      "a.test.ts",
      [
        { name: "sum adds", each: false },
        { name: "sum rejects %s", each: true }
      ]
    ],
    ["b.test.ts", [{ name: "sum carries", each: false }]]
  ]);
  const passing = [
    "a.test.ts :: sum is zero for none",
    "a.test.ts :: sum adds",
    "a.test.ts :: sum rejects 1",
    "a.test.ts :: sum rejects 2",
    "b.test.ts :: sum carries"
  ];

  it("judges a new test against the tests that were already there", () => {
    expect(judgedAgainst(passing, added, new Set())).toEqual([
      "a.test.ts :: sum is zero for none"
    ]);
  });

  it("counts a new test, every case of it, once it has earned its place", () => {
    expect(
      judgedAgainst(passing, added, new Set(["a.test.ts :: sum rejects %s"]))
    ).toEqual([
      "a.test.ts :: sum is zero for none",
      "a.test.ts :: sum rejects 1",
      "a.test.ts :: sum rejects 2"
    ]);
  });

  it("keeps an old test whose title only looks like a new plain test's", () => {
    const plain = new Map([
      ["c.test.ts", [{ name: "charges $5 fee", each: false }]]
    ]);
    expect(
      judgedAgainst(["c.test.ts :: charges $10 fee"], plain, new Set())
    ).toEqual(["c.test.ts :: charges $10 fee"]);
  });
});

describe("mutantsOf and data tables", () => {
  it("leaves the literals of a top-level data table alone", () => {
    const source = `export const CODES = ["a", "b", "c"];
export function first(n: number) { return n > 0 ? CODES[0] : "none"; }`;
    const texts = mutantsOf("a.ts", source, null).map((m) =>
      applyMutant(source, m)
    );
    expect(
      texts.some((t) => t.includes('[ "", "b"') || t.includes('["", "b"'))
    ).toBe(false);
    expect(texts.some((t) => t.includes('CODES[0] : ""'))).toBe(true);
  });
});

describe("testsOf", () => {
  it("finds tests in a describe that takes options, or a modifier", () => {
    const source = `describe("notes", { timeout: 30_000 }, () => {
  it("print as typed", async () => {});
});
describe.skip("later", () => { it.only("runs", () => {}); });`;
    expect(testsOf("a.test.ts", source).map((t) => t.name)).toEqual([
      "notes print as typed",
      "later runs"
    ]);
  });

  it("marks which tests are it.each templates", () => {
    const source = `it("costs $5", () => {});
it.each([[1]])("rejects %s", () => {});`;
    expect(testsOf("a.test.ts", source).map((t) => t.each)).toEqual([
      false,
      true
    ]);
  });
});

describe("testsOf and identifiersIn", () => {
  it("gives each test its range, and the names its body uses", () => {
    const source = `it("adds", () => { expect(add(1, 2)).toBe(3); });
it("rounds", () => { expect(round(1.5)).toBe(2); });`;
    const [adds, rounds] = testsOf("a.test.ts", source);
    expect(adds?.name).toBe("adds");
    const used = identifiersIn(
      "a.test.ts",
      source,
      rounds?.start ?? 0,
      rounds?.end ?? 0
    );
    expect(used.has("round")).toBe(true);
    expect(used.has("add")).toBe(false);
  });
});

describe("reachable", () => {
  it("follows the declarations a seed names, seeds first", () => {
    const source = `const RATE = 2;
function round(n: number) { return Math.round(n); }
export function total(n: number) { return round(n * RATE); }
export function unrelated() { return 1; }`;
    expect(reachable("a.ts", source, ["total"])).toEqual([
      "total",
      "round",
      "RATE"
    ]);
  });
});

describe("namePattern", () => {
  it("selects exactly one test, escaping what a regex would read", () => {
    const re = new RegExp(namePattern(["parses (a) + b?"]));
    expect(re.test("parses (a) + b?")).toBe(true);
    expect(re.test("parses (a) + b? again")).toBe(false);
  });

  it("joins describe titles the way vitest's -t reads them", () => {
    const re = new RegExp(namePattern(["isAdult", "under", "is false at 17"]));
    expect(re.test("isAdult > under > is false at 17")).toBe(true);
  });

  it("selects every case of an it.each template", () => {
    const re = new RegExp(namePattern(["rejects %s"]));
    expect(re.test("rejects 17")).toBe(true);
  });
});
