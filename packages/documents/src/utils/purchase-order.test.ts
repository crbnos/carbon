// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { describe, expect, it } from "vitest";
import { getLineDescription, getLineSupplierPartId } from "./purchase-order";

type Line = Database["public"]["Views"]["purchaseOrderLines"]["Row"];
const line = (overrides: Partial<Line>) =>
  ({ purchaseOrderLineType: "Part", ...overrides }) as Line;

describe("getLineDescription", () => {
  it("prints a legacy line as the email did before the display choice", () => {
    expect(
      getLineDescription(
        line({ itemReadableId: "P000123.B", supplierPartId: "SUP-778" })
      )
    ).toBe("P000123.B (SUP-778)");
    expect(
      getLineDescription(
        line({
          itemReadableId: "P000123.B",
          supplierPartId: "",
          supplierPartIdFromSupplier: "SUP-778"
        })
      )
    ).toBe("P000123.B (SUP-778)");
  });
});

describe("getLineSupplierPartId", () => {
  // The item id already prints on the line, so repeating it adds nothing.
  it("trims the number before it returns or compares it", () => {
    expect(getLineSupplierPartId(line({ supplierPartId: "  SUP-778  " }))).toBe(
      "SUP-778"
    );
    expect(
      getLineSupplierPartId(
        line({ itemReadableId: "P000123.B", supplierPartId: " P000123.B " })
      )
    ).toBeNull();
  });

  // A Service line's PDF row prints its description, not its item id.
  it("compares with the identifier the caller says the line shows", () => {
    const service = line({
      purchaseOrderLineType: "Service",
      itemReadableId: "Anodizing",
      description: "Black anodize, Type II",
      supplierPartId: "Anodizing"
    });
    expect(getLineSupplierPartId(service, service.description)).toBe(
      "Anodizing"
    );
    expect(getLineSupplierPartId(service, " Anodizing ")).toBeNull();
  });
});
