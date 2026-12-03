// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { adminApprovalApproverIds } from "./models";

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
