// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { identifiersIn } from "./mutants";
import {
  matchesTemplate,
  namePattern,
  newTestNames,
  testNamesOf,
  testsOf
} from "./tests";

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
