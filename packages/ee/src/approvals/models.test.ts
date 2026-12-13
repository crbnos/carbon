// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { adminApprovalApproverIds, tierCeilings } from "./models";

describe("adminApprovalApproverIds", () => {
  it("is every approver but the one who asked", () => {
    expect(adminApprovalApproverIds(["a", "b", "c"], "a")).toEqual(["b", "c"]);
  });

  it("is the one who asked when nobody else can approve", () => {
    expect(adminApprovalApproverIds(["a"], "a")).toEqual(["a"]);
  });

  it("is nobody when the one who asked is not an approver either", () => {
    expect(adminApprovalApproverIds([], "staff")).toEqual([]);
  });

  it("does not let a non-approver requester approve", () => {
    expect(adminApprovalApproverIds(["b"], "staff")).toEqual(["b"]);
  });

  it("is only the picked Admin when one was picked", () => {
    expect(adminApprovalApproverIds(["a", "b", "c"], "a", "c")).toEqual(["c"]);
    expect(adminApprovalApproverIds(["a", "b"], "a", "gone")).toEqual([]);
  });
});

const rule = (lowerBoundAmount: number, enabled = true) => ({
  lowerBoundAmount,
  enabled
});

describe("tierCeilings", () => {
  it("ends each tier at the next tier's floor, and the top tier nowhere", () => {
    const ceiling = tierCeilings([rule(0), rule(500), rule(2000)]);
    expect([ceiling(0), ceiling(500), ceiling(2000)]).toEqual([
      500,
      2000,
      null
    ]);
  });

  it("ends no tier at a disabled rule, which matches nothing", () => {
    const ceiling = tierCeilings([rule(0), rule(500), rule(2000, false)]);
    expect([ceiling(500), ceiling(2000)]).toEqual([null, null]);
  });
});
