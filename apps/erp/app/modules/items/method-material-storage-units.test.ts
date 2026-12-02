// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { methodMaterialValidator } from "./items.models";

// A valid methodMaterial payload minus storageUnitIds.
const base = {
  id: "mm1",
  makeMethodId: "mk1",
  order: 1,
  itemType: "Part" as const,
  methodType: "Pull from Inventory" as const,
  sourcingType: "Specified" as const,
  quantity: 2,
  unitOfMeasureCode: "EA"
};

describe("methodMaterialValidator.storageUnitIds", () => {
  const parse = (storageUnitIds: unknown) =>
    methodMaterialValidator.safeParse({ ...base, storageUnitIds });

  it("parses the web form's JSON-string map to an object", () => {
    const r = parse('{"loc1":"su1"}');
    expect(r.success && r.data.storageUnitIds).toEqual({ loc1: "su1" });
  });

  it("accepts a JSON-string {} and an already-parsed object map", () => {
    expect(parse("{}").success && parse("{}").data?.storageUnitIds).toEqual({});
    const r = parse({ loc1: "su1" });
    expect(r.success && r.data.storageUnitIds).toEqual({ loc1: "su1" });
  });

  it("accepts null and an omitted field", () => {
    expect(parse(null).success && parse(null).data?.storageUnitIds).toBeNull();
    const omitted = methodMaterialValidator.safeParse({ ...base });
    expect(omitted.success && omitted.data.storageUnitIds).toBeUndefined();
  });

  it("rejects a blank or whitespace-only id", () => {
    for (const id of ["", "   "]) {
      expect(methodMaterialValidator.safeParse({ ...base, id }).success).toBe(
        false
      );
    }
  });

  it("rejects malformed strings and non-object JSON", () => {
    for (const bad of ["not json", "false", "123", '["a"]']) {
      expect(parse(bad).success).toBe(false);
    }
  });
});
