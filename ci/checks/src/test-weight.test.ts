// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyMutant,
  type Kills,
  matchesTemplate,
  mutantsOf,
  newTestNames,
  testNamesOf,
  testsOf,
  identifiersIn,
  reachable,
  namePattern,
  verdicts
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
});

describe("verdicts", () => {
  const kills: Kills = new Map([
    ["old", new Set(["m1", "m2"])],
    ["new-unique", new Set(["m2", "m3"])],
    ["new-redundant", new Set(["m1"])],
    ["new-nothing", new Set()]
  ]);

  it("passes a new test that catches a mistake no other test does", () => {
    expect(verdicts(["new-unique"], kills)).toEqual([]);
  });

  it("fails a new test whose every kill another test also makes", () => {
    expect(verdicts(["new-redundant"], kills)).toEqual([
      { test: "new-redundant", kills: 1, reason: "redundant" }
    ]);
  });

  it("fails a new test that kills nothing", () => {
    expect(verdicts(["new-nothing"], kills)).toEqual([
      { test: "new-nothing", kills: 0, reason: "kills-nothing" }
    ]);
  });

  it("fails two new tests that only duplicate each other", () => {
    const twins: Kills = new Map([
      ["a", new Set(["m1"])],
      ["b", new Set(["m1"])]
    ]);
    expect(verdicts(["a", "b"], twins).map((v) => v.test)).toEqual(["a", "b"]);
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
