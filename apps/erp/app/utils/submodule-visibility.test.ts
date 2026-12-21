// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  moduleLanding,
  orderedGroups,
  submoduleLayout,
  visibleGroups
} from "./submodule-visibility";

const parts = { to: "/x/items/parts" };
const materials = { to: "/x/items/materials" };
const tools = { to: "/x/items/tools" };
const units = { to: "/x/items/units" };
const groups = [
  { name: "Items", routes: [parts, materials, tools] },
  { name: "Configure", routes: [units] }
];

const layout = (hidden: string[], order: string[] = []) => ({
  hidden: new Set(hidden),
  order: new Map(order.map((key, index) => [key, index]))
});

describe("submoduleLayout", () => {
  it("joins the lists of every module row", () => {
    const result = submoduleLayout([
      { hiddenSubmodules: [parts.to], submoduleOrder: [tools.to, parts.to] },
      { hiddenSubmodules: [], submoduleOrder: [units.to] },
      {}
    ]);
    expect([...result.hidden]).toEqual([parts.to]);
    expect([...result.order]).toEqual([
      [tools.to, 0],
      [parts.to, 1],
      [units.to, 0]
    ]);
  });
});

describe("orderedGroups", () => {
  it("puts a sub-module with no saved place last, in code order", () => {
    const result = orderedGroups(groups, layout([], [tools.to]).order);
    expect(result[0].routes).toEqual([tools, parts, materials]);
  });
});

describe("visibleGroups", () => {
  it("shows everything if the user hid all that they can still see", () => {
    const hidden = new Set([parts.to, materials.to, tools.to, units.to]);
    expect(visibleGroups(groups, hidden)).toEqual(groups);
  });
});

describe("moduleLanding", () => {
  it("keeps the link if the module does not open on a hidden sub-module", () => {
    expect(
      moduleLanding("parts", parts.to, parts.to, groups, layout([units.to]))
    ).toBe(parts.to);
  });

  it("opens the hidden sub-module if nothing else is left inside the module", () => {
    const projects = { to: "/x/projects" };
    const myTime = { to: "/x/timesheet" };
    const manage = [{ name: "Manage", routes: [projects, myTime] }];
    expect(
      moduleLanding(
        "projects",
        projects.to,
        projects.to,
        manage,
        layout([projects.to])
      )
    ).toBe(projects.to);
  });

  it("carries the q of the first sub-module left", () => {
    const all = { to: "/x/documents/search" };
    const mine = { to: "/x/documents/search", q: "my" };
    const documents = [{ name: "", routes: [all, mine] }];
    expect(
      moduleLanding("documents", all.to, all.to, documents, layout([all.to]))
    ).toBe("/x/documents/search?q=my");
  });
});
