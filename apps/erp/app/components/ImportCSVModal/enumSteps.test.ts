// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { fieldMappings } from "~/modules/shared/shared.models";
import { isColumnMapped, isEnumStepAsked } from "./enumSteps";

const askedSteps = (
  table: keyof typeof fieldMappings,
  columnMappings: Record<string, string>
) =>
  Object.entries(fieldMappings[table])
    .filter(([_, field]) => isEnumStepAsked(field, columnMappings))
    .map(([name]) => name);

describe("isColumnMapped", () => {
  it.each([
    ["Region", true],
    ["", false],
    ["None", false],
    ["N/A", false],
    [undefined, false]
  ])("%s → %s", (column, mapped) => {
    expect(isColumnMapped(column)).toBe(mapped);
  });
});

describe("isEnumStepAsked", () => {
  it("never asks a field that is not an enum", () => {
    expect(isEnumStepAsked({ type: "string" }, {})).toBe(false);
  });
});

describe("journal entry wizard steps", () => {
  it("asks for a dimension only when its value column is mapped", () => {
    expect(
      askedSteps("journalEntry", {
        dimension1Value: "None",
        dimension2Value: "Region"
      })
    ).toEqual(["status", "dimension2"]);
  });
});
