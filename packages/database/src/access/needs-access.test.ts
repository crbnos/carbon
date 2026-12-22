// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { reasonText } from "../database-error";
import type { AccessActor } from "./admits";
import { type NeedsAccessReason, refusalReason } from "./needs-access";
import type { ExpandedClaims } from "./resolve";

const needs = (
  match: "all" | "any",
  ...pages: [string, string][]
): NeedsAccessReason =>
  ({
    code: "needsAccess",
    values: { pages: pages.map(([page, level]) => ({ page, level })), match }
  }) as NeedsAccessReason;

describe("needsAccess", () => {
  it("names one page and the level it needs", () => {
    expect(
      reasonText(needs("all", ["accounting.journalEntries", "View"]))
    ).toBe("You need Accounting › Journal Entries: View");
  });
});

const holding = (...pages: string[]): AccessActor => ({
  type: "user",
  role: "employee",
  permissions: Object.fromEntries(
    pages.map((page) => [
      page,
      { view: ["c1"], create: ["c1"], update: ["c1"], delete: ["c1"] }
    ])
  ) as ExpandedClaims
});
const nobody = holding();

describe("refusalReason", () => {
  it("names the one page of a one-page gate, with its level", () => {
    expect(
      refusalReason({ "accounting.journalEntries": "View" }, nobody, "c1")
    ).toEqual({
      code: "needsAccess",
      values: {
        pages: [{ page: "accounting.journalEntries", level: "View" }],
        match: "all"
      }
    });
  });

  it("names every page the actor lacks as needed, each at its own level", () => {
    expect(
      refusalReason(
        {
          "production.jobs": "View",
          "sales.returns": "Edit",
          "quality.issues": "Create"
        },
        holding("production.jobs"),
        "c1"
      )
    ).toEqual({
      code: "needsAccess",
      values: {
        pages: [
          { page: "sales.returns", level: "Edit" },
          { page: "quality.issues", level: "Create" }
        ],
        match: "all"
      }
    });
  });

  it("names every page of a list or anyOf, any one enough, at the lowest level asked of it", () => {
    const expected = {
      code: "needsAccess",
      values: {
        pages: [
          { page: "parts.parts", level: "View" },
          { page: "parts.tools", level: "Edit" }
        ],
        match: "any"
      }
    };
    const list = [
      { "parts.parts": "Edit" },
      { "parts.tools": "Edit" },
      { "parts.parts": "View" }
    ] as const;
    expect(refusalReason(list, nobody, "c1")).toEqual(expected);
    expect(refusalReason({ anyOf: list }, nobody, "c1")).toEqual(expected);
  });

  it("names no page for a requirement that asks for none", () => {
    expect(refusalReason({}, nobody, "c1")).toBeNull();
    expect(refusalReason([{}, {}], nobody, "c1")).toBeNull();
    expect(refusalReason("system", nobody, "c1")).toBeNull();
    expect(refusalReason("employee", nobody, "c1")).toBeNull();
  });
});
