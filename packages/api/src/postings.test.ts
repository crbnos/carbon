// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  admits,
  type ExpandedClaims,
  userActor
} from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import { combineGates, ownTimeRule, postingGate } from "./postings";

const COMPANY = "c1";
const projectsEdit = { "projects.projects": "Edit" } as const;
const rule = ownTimeRule(projectsEdit);

// A member of the company who holds nothing on Projects.
const member = userActor({ role: "employee", permissions: {} });
const projectEditor = userActor({
  role: "employee",
  permissions: {
    "projects.projects": {
      view: [COMPANY],
      create: [COMPANY],
      update: [COMPANY],
      delete: []
    }
  } satisfies ExpandedClaims
});

describe("ownTimeRule", () => {
  it("lets a member with no Projects access post their own time", () => {
    const required = rule(
      { employeeId: "u1" },
      { userId: "u1", apiKey: false }
    );
    expect(required).toBe("employee");
    expect(admits(member, COMPANY, required)).toBe(true);
  });

  it("refuses a member another person's time, and admits a Projects editor", () => {
    const required = rule(
      { employeeId: "u2" },
      { userId: "u1", apiKey: false }
    );
    expect(required).toEqual(projectsEdit);
    expect(admits(member, COMPANY, required)).toBe(false);
    expect(admits(projectEditor, COMPANY, required)).toBe(true);
  });

  it("asks an API key for Projects whatever employee it names", () => {
    expect(rule({ employeeId: "u1" }, { userId: "u1", apiKey: true })).toEqual(
      projectsEdit
    );
  });
});

describe("postingGate", () => {
  it("resolves a keyed posting by its type", () => {
    expect(postingGate("issue", "convertEntity")).toEqual({
      "inventory.trackedEntities": "Edit"
    });
    expect(postingGate("issue", "jobOperationBatchComplete")).toEqual({
      "production.batches": "Edit"
    });
  });

  it("asks only membership of a type that is open to every member", () => {
    expect(postingGate("issue", "jobCompleteMakeToOrder")).toEqual({});
  });

  // A timer's End needs more than its Start: Edit, not Create.
  it("resolves the timer by its action", () => {
    expect(postingGate("operation-timer", "Start")).toEqual({
      "production.jobs": "Create"
    });
    expect(postingGate("operation-timer", "End")).toEqual({
      "production.jobs": "Edit"
    });
  });

  it("refuses a type the posting does not take", () => {
    expect(() => postingGate("issue", "nonsense" as never)).toThrow(/type/);
  });
});

describe("combineGates", () => {
  it("asks every page, each at the highest level any gate asks", () => {
    expect(
      combineGates(
        { "production.jobs": "Create" },
        { "production.jobs": "Edit", "production.batches": "Edit" },
        {}
      )
    ).toEqual({ "production.jobs": "Edit", "production.batches": "Edit" });
  });
});
