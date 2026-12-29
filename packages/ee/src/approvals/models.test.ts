// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  adminApprovalApproverIds,
  listedPersonCanApprove,
  type RuleApprover,
  ruleApproverFieldErrors,
  tierCeilings
} from "./models";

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

describe("ruleApproverFieldErrors", () => {
  const groups = new Set(["purchasing-managers"]);
  const person = (overrides: Partial<RuleApprover> = {}): RuleApprover => ({
    name: "Dana Buyer",
    active: true,
    isConsoleOperator: false,
    ...overrides
  });
  const people = new Map<string, RuleApprover>([
    ["dana", person()],
    ["pat", person({ name: "Pat Invited", active: false })],
    ["alex", person({ name: "Alex Gone", active: false })],
    ["casey", person({ name: "Casey Morgan", isConsoleOperator: true })]
  ]);

  it("is empty when every group is the company's and every person can approve", () => {
    expect(
      ruleApproverFieldErrors(
        {
          approverGroupIds: ["purchasing-managers", "dana"],
          defaultApproverId: "dana"
        },
        groups,
        people
      )
    ).toEqual({});
  });

  it("names the people who are not active employees on the field that names them", () => {
    expect(
      ruleApproverFieldErrors(
        {
          approverGroupIds: ["purchasing-managers", "pat", "alex", "pat"],
          defaultApproverId: "alex"
        },
        groups,
        people
      )
    ).toEqual({
      approverGroupIds: "Not an active employee: Pat Invited, Alex Gone",
      defaultApproverId: "Not an active employee: Alex Gone"
    });
  });

  it("refuses a Console Operator account, which cannot sign in to approve", () => {
    expect(
      ruleApproverFieldErrors(
        { approverGroupIds: ["casey", "pat"], defaultApproverId: "casey" },
        groups,
        people
      )
    ).toEqual({
      approverGroupIds:
        "Not an active employee: Pat Invited. Console Operator accounts cannot approve: Casey Morgan",
      defaultApproverId:
        "Console Operator accounts cannot approve: Casey Morgan"
    });
  });

  it("does not find a person or group of another company", () => {
    expect(
      ruleApproverFieldErrors(
        {
          approverGroupIds: ["dana", "elsewhere"],
          defaultApproverId: "elsewhere"
        },
        groups,
        people
      )
    ).toEqual({
      approverGroupIds: "Approver not found",
      defaultApproverId: "Approver not found"
    });
  });
});

describe("listedPersonCanApprove", () => {
  it("is an active person with a real email", () => {
    expect(
      listedPersonCanApprove({ active: true, email: "dana@customer.com" })
    ).toBe(true);
  });

  it("is not a pending invitee or a deactivated person", () => {
    expect(
      listedPersonCanApprove({ active: false, email: "pat@customer.com" })
    ).toBe(false);
  });
});
