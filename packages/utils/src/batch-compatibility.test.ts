// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  compactBatchRules,
  DEFAULT_BATCH_RULES,
  type MemberValueSets,
  mustViolations,
  resolveBatchRules
} from "./batch-compatibility";

describe("resolveBatchRules", () => {
  it("returns today's suggestion-signature defaults for null", () => {
    // These EXACT defaults reproduce lineSignature (substance/grade/dimension).
    // If this ever changes, existing users' suggestion groups reshuffle.
    expect(resolveBatchRules(null)).toEqual({
      item: "ignore",
      substance: "guide",
      grade: "guide",
      dimension: "guide",
      form: "ignore",
      finish: "ignore",
      producedItem: "ignore"
    });
  });

  it("ignores unknown keys and invalid levels", () => {
    const raw = {
      substance: "loud",
      grade: "must",
      bogus: "must"
    } as unknown as Parameters<typeof resolveBatchRules>[0];
    expect(resolveBatchRules(raw)).toEqual({
      ...DEFAULT_BATCH_RULES,
      grade: "must"
    });
  });
});

describe("compactBatchRules", () => {
  it("returns null when everything is at its default (round-trips NULL)", () => {
    expect(compactBatchRules(resolveBatchRules(null))).toBeNull();
  });

  it("keeps only the non-default dimensions", () => {
    const resolved = resolveBatchRules({ finish: "must", grade: "ignore" });
    expect(compactBatchRules(resolved)).toEqual({
      finish: "must",
      grade: "ignore"
    });
  });
});

describe("mustViolations", () => {
  const rules = resolveBatchRules({ finish: "must" });

  it("skips members with no value for the dimension (unrecorded passes)", () => {
    const members: MemberValueSets[] = [
      { finish: ["anodized"] },
      {},
      { finish: [] }
    ];
    expect(mustViolations(rules, members)).toEqual([]);
  });

  it("never enforces a guide or ignore dimension", () => {
    const guideRules = resolveBatchRules(null); // substance is guide by default
    const members: MemberValueSets[] = [
      { substance: ["steel"] },
      { substance: ["aluminum"] }
    ];
    expect(mustViolations(guideRules, members)).toEqual([]);
  });

  it("producedItem must refuses members producing different items", () => {
    const produced = resolveBatchRules({ producedItem: "must" });
    const members: MemberValueSets[] = [
      { producedItem: ["SALAD-01"] },
      { producedItem: ["SALAD-02"] }
    ];
    expect(mustViolations(produced, members)).toEqual(["producedItem"]);
    expect(
      mustViolations(produced, [
        { producedItem: ["SALAD-01"] },
        { producedItem: ["SALAD-01"] }
      ])
    ).toEqual([]);
  });
});
