// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { t } from "../definition/types";
import { entityValue, fromColumn, primitiveValue } from "./values";

describe("fromColumn", () => {
  it("turns a non-finite number into nothing", () => {
    expect(fromColumn(t.number, "abc")).toEqual(primitiveValue("null", null));
  });

  it("treats an empty entity column as nothing", () => {
    expect(fromColumn(t.entity("part"), "")).toEqual(
      primitiveValue("null", null)
    );
  });

  it("turns a missing list column into an empty list", () => {
    expect(
      fromColumn(t.list({ kind: "primitive", of: "string" }), null)
    ).toEqual({
      kind: "list",
      of: { kind: "primitive", of: "string" },
      items: []
    });
  });

  it("builds entity items from a list of ids", () => {
    const type = t.list({ kind: "entity", of: "part" });
    expect(fromColumn(type, ["p1", "p2"])).toEqual({
      kind: "list",
      of: { kind: "entity", of: "part" },
      items: [entityValue("part", "p1"), entityValue("part", "p2")]
    });
  });
});
