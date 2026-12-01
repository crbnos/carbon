// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { resolveResponsibleEmployee } from "./responsible-employee";

const RUNGS = {
  projectManager: "project-manager",
  item: "item-owner",
  itemGroup: "group-owner",
  location: "location-owner",
  company: "company-owner"
};

describe("resolveResponsibleEmployee", () => {
  // An action in a project segment belongs to the project's manager first.
  it.each([
    ["the project's manager", {}, "project-manager"],
    ["the item's owner", { projectManager: null }, "item-owner"],
    ["the group's", { projectManager: undefined, item: null }, "group-owner"],
    [
      "the location's",
      { projectManager: null, item: null, itemGroup: null },
      "location-owner"
    ],
    [
      "the company's",
      { projectManager: null, item: null, itemGroup: null, location: null },
      "company-owner"
    ],
    [
      "no one",
      {
        projectManager: null,
        item: null,
        itemGroup: null,
        location: null,
        company: null
      },
      null
    ]
  ])("assigns %s when every rung above is empty", (_name, empty, owner) => {
    expect(resolveResponsibleEmployee({ ...RUNGS, ...empty })).toBe(owner);
  });
});
