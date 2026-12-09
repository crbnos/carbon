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
