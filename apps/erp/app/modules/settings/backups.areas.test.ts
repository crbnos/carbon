// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";

import { areaLabel, BACKUP_SUMMARY_GROUPS, tableArea } from "./settings.utils";

describe("tableArea", () => {
  it("maps a headline entity to its popover group", () => {
    expect(tableArea("salesOrder")).toBe("sales");
    expect(tableArea("job")).toBe("production");
  });

  it("maps a child table the popover never lists", () => {
    // The disclosure screen names tables the popover has no headline for, so
    // the map has to reach further than the groups do.
    expect(tableArea("jobOperationDependency")).toBe("production");
    expect(tableArea("salesOrderLine")).toBe("sales");
  });

  it("returns other for an unmapped table rather than guessing", () => {
    expect(tableArea("someTableThatDoesNotExist")).toBe("other");
  });

  it("keeps every group's own tables consistent with the group area", () => {
    // Guards against the two sources drifting: a table listed under quality in
    // the popover must not resolve to items on the disclosure screen.
    for (const group of BACKUP_SUMMARY_GROUPS) {
      for (const [, table] of group.entities) {
        expect(tableArea(table)).toBe(group.area);
      }
    }
  });
});

describe("areaLabel", () => {
  it("names every area apart from the others", () => {
    const areas = [
      ...new Set([...BACKUP_SUMMARY_GROUPS.map(({ area }) => area), "other"])
    ];
    const labels = areas.map((area) => areaLabel(area as never));
    expect(labels.every(Boolean)).toBe(true);
    expect(new Set(labels).size).toBe(areas.length);
  });

  it("reads an unknown key as Other instead of crashing", () => {
    expect(areaLabel("nonsense")).toBe(areaLabel("other"));
  });
});
