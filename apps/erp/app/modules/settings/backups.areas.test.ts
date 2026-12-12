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

  it("returns other for an unmapped table rather than guessing", () => {
    expect(tableArea("someTableThatDoesNotExist")).toBe("other");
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
});
