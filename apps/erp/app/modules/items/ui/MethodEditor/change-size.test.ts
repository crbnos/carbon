// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodChange } from "../../items.models";
import { changeSizeOfChangeset } from "./change-size";

const update = (
  entity: MethodChange["entity"],
  fields: Record<string, unknown>
): MethodChange => ({ op: "update", entity, lineageId: "L1", fields });

describe("changeSizeOfChangeset", () => {
  it("is null for no changes", () => {
    expect(changeSizeOfChangeset([])).toBeNull();
  });

  it("is a Patch when only the words an operator reads change", () => {
    expect(
      changeSizeOfChangeset([
        update("operation", { description: "Deburr edges" }),
        update("step", { name: "Check torque" })
      ])
    ).toBe("Patch");
  });

  it("is Minor when a value changes beside the words", () => {
    expect(
      changeSizeOfChangeset([
        update("step", { name: "Check torque" }),
        update("operation", { setupTime: 5 })
      ])
    ).toBe("Minor");
  });

  it("is Major when a step is turned off, added or moved", () => {
    expect(changeSizeOfChangeset([update("step", { active: false })])).toBe(
      "Major"
    );
    expect(
      changeSizeOfChangeset([
        { op: "create", entity: "step", ref: "r1", fields: { name: "New" } }
      ])
    ).toBe("Major");
    expect(
      changeSizeOfChangeset([
        {
          op: "move",
          entity: "step",
          lineageId: "L1",
          to: { operation: { lineageId: "O2" } }
        }
      ])
    ).toBe("Major");
  });

  it("is Minor when a part moves to another operation", () => {
    expect(
      changeSizeOfChangeset([
        {
          op: "move",
          entity: "material",
          lineageId: "M1",
          to: { operation: null }
        }
      ])
    ).toBe("Minor");
  });
});
