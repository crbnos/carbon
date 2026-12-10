// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { judgedAgainst, judgeTest } from "./judge";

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

describe("judgeTest", () => {
  /** A probe scripted per mutant: what the test alone does, and which other tests fail (each run in turn). */
  const probe = (
    script: Record<
      string,
      { alone: boolean | null; others?: (Set<string> | null)[] }
    >,
    timeLeft = () => 1000
  ) => {
    const runs: Record<string, number> = {};
    return {
      timeLeft,
      alone: async (mutant: string) =>
        mutant in script
          ? (script[mutant] as { alone: boolean | null }).alone
          : false,
      others: async (mutant: string) => {
        runs[mutant] = (runs[mutant] ?? 0) + 1;
        return script[mutant]?.others?.[runs[mutant] - 1] ?? new Set<string>();
      }
    };
  };

  it("passes a test that catches a mutant no other test catches", async () => {
    expect(
      await judgeTest(
        ["m1", "m2"],
        probe({ m1: { alone: false }, m2: { alone: true } })
      )
    ).toBe("earns");
  });

  it("fails a test whose every catch another test also makes", async () => {
    const other = new Set(["old"]);
    expect(
      await judgeTest(
        ["m1"],
        probe({ m1: { alone: true, others: [other, other] } })
      )
    ).toBe("redundant");
  });

  it("counts another test as catching a mutant only when it fails again", async () => {
    expect(
      await judgeTest(
        ["m1"],
        probe({ m1: { alone: true, others: [new Set(["flaky"]), new Set()] } })
      )
    ).toBe("earns");
  });

  it("fails a test that catches no mutant", async () => {
    expect(await judgeTest(["m1", "m2"], probe({}))).toBe("kills-nothing");
  });

  it("leaves a test unjudged when a run gave no answer, rather than failing it", async () => {
    expect(
      await judgeTest(
        ["m1", "m2"],
        probe({
          m1: { alone: null },
          m2: { alone: true, others: [new Set(["old"]), new Set(["old"])] }
        })
      )
    ).toBe("undecided");
  });

  it("leaves a test unjudged when the budget ends first", async () => {
    let left = 1;
    const ending = probe({ m1: { alone: false } }, () => left--);
    expect(await judgeTest(["m1", "m2"], ending)).toBe("undecided");
  });

  it("has nothing to say about a test with no mutant to try", async () => {
    expect(await judgeTest([], probe({}))).toBe("untried");
  });
});
