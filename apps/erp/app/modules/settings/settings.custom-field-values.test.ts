// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { DataType } from "~/modules/shared/types";
import {
  type CustomFieldType,
  classifyCustomFieldKeys
} from "./settings.service";

const field = (dataTypeId: DataType, listOptions: string[] | null = null) => ({
  id: "field",
  dataTypeId,
  listOptions
});

// The keys a save refuses, whether as not a field or as a value its field
// never takes.
const refused = (
  sent: Record<string, unknown>,
  fields: CustomFieldType[],
  stored: (Record<string, unknown> | null)[]
) => {
  const { notFields, badValues } = classifyCustomFieldKeys(
    sent,
    fields,
    stored
  );
  return [...notFields, ...badValues];
};

// No record read: a refused key is refused outright.

describe("classifyCustomFieldKeys", () => {
  // Each value is one the properties panel's input for that type sends.
  it("refuses a key that is not one of the table's fields, and writes the others", () => {
    expect(
      classifyCustomFieldKeys(
        { field: "Red", other: "x" },
        [field(DataType.Text)],
        []
      )
    ).toEqual({ write: { field: "Red" }, notFields: ["other"], badValues: [] });
  });

  // The panel posts the whole stored map back with one value changed.
  // A JSONB read returns object members in its own order.
  it("keeps a held object sent with its members in another order", () => {
    expect(
      refused(
        { retired: { b: 2, a: 1 } },
        [field(DataType.Boolean)],
        [{ retired: { a: 1, b: 2 } }]
      )
    ).toEqual([]);
  });
});
